import { Agent, createServer, request as httpRequest } from 'node:http';
import { HttpError, readBody, same, send } from '../../packages/wire-node/src/protocol.mjs';
import { createStarterApp } from '../../bootstrap/app.mjs';
import { validateWorkerId } from '../../config/shard-link.mjs';
import { isLocal } from '../Http/Middleware/WebSecurity.mjs';
import { createServerUsage, createUsageLedger, validUsageSample } from './ServerUsage.mjs';
import { announceListener } from './ListenerAnnouncement.mjs';
import { controlCall, controlHeader, controlPrefix, forwardHeader, forwardProof, probeProof, randomId, replyHeader, sharedIdentity, signedReply, validId, verifyControl } from './ShardLink.mjs';

const leaseMs = 5500;
const maxWorkers = 16;
const options = { requestTimeout: 60_000, headersTimeout: 15_000 };
const nonnegativeInt = value => Number.isSafeInteger(value) && value >= 0;
const hopHeaders = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'expect', forwardHeader, controlHeader, replyHeader]);

function forwardedHeaders(headers) {
  const connection = String(headers.connection ?? '').split(',').map(name => name.trim().toLowerCase());
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !hopHeaders.has(name) && !connection.includes(name)));
}

function attestListener(worker, key, agent) {
  return new Promise((resolve, reject) => {
    const challenge = randomId();
    let socket;
    const probe = httpRequest({ host: '127.0.0.1', port: worker.port, agent,
      path: `${controlPrefix}/probe?challenge=${challenge}`, headers: { [forwardHeader]: worker.proof },
      signal: AbortSignal.timeout(2200) }, response => {
      let proof = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        proof += chunk;
        if (proof.length > 64) response.destroy(new Error('Invalid worker proof'));
      });
      response.once('error', reject);
      response.once('end', () => {
        if (socket && response.statusCode === 200 && same(proof, probeProof(key, worker.id, worker.instance, challenge))) resolve(socket);
        else reject(new Error('Worker listener could not be authenticated'));
      });
    });
    probe.once('socket', value => { socket = value; });
    probe.once('error', reject);
    probe.end();
  });
}

async function forwardRequest(req, res, worker, key) {
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  res.once('close', () => agent.destroy());
  const headers = forwardedHeaders(req.headers);
  headers[forwardHeader] = worker.proof;
  const fail = () => {
    agent.destroy();
    if (res.destroyed || res.writableEnded || req.aborted) return;
    worker.available = false;
    if (res.headersSent) res.destroy();
    else send(res, 502, { error: 'Worker is unavailable. Retry the request.' });
  };
  let upstream, socket;
  try {
    socket = await attestListener(worker, key, agent);
    if (req.aborted || res.destroyed) { agent.destroy(); return; }
    upstream = httpRequest({ host: '127.0.0.1', port: worker.port, method: req.method, path: req.url, headers, agent });
  } catch { fail(); return; }
  upstream.once('error', fail);
  upstream.setTimeout(65_000, () => upstream.destroy(new Error('Worker response timed out')));
  upstream.once('response', response => {
    if (res.destroyed) { response.destroy(); return; }
    res.writeHead(response.statusCode, forwardedHeaders(response.headers));
    response.once('error', fail);
    response.pipe(res);
  });
  req.once('aborted', () => upstream.destroy());
  res.once('close', () => { if (!res.writableFinished) upstream.destroy(); });
  upstream.once('socket', assigned => {
    // Do not send client paths, cookies, or bodies to a port that was reused by another process.
    if (assigned !== socket || assigned.destroyed) upstream.destroy(new Error('Verified worker connection closed'));
    else req.pipe(upstream);
  });
}

function armShutdown(server, cleanup) {
  let stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    cleanup?.();
    const force = setTimeout(() => server.closeAllConnections(), 2500);
    force.unref();
    server.close(() => clearTimeout(force));
  }
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.once('disconnect', stop);
  process.on('message', msg => { if (msg?.type === 'wire:shutdown') stop(); });
}

export async function runLinkedMain({ config, deliver, key }) {
  const workers = new Map(), replay = new Map();
  const meter = createServerUsage(), ledger = createUsageLedger();
  const app = createStarterApp({ ...config, deliver, topology, sharedRuntime: true });
  const identity = await sharedIdentity(config).catch(error => { app.close(); throw error; });
  const local = app.handler();
  let cursor = 0;

  const online = (worker, now) => worker.available && now - worker.heartbeatAt <= leaseMs;
  function topology() {
    const at = Date.now(), sample = meter.snapshot();
    const peers = [...workers.values()];
    const active = peers.filter(worker => online(worker, at));
    // The public listener already counts relayed traffic; sum only worker resources here.
    const usage = ledger.summarize([{ row: sample, online: true }], at);
    usage.rss += active.reduce((sum, row) => sum + row.usage.rss, 0);
    usage.cpu = usage.cpu === null || active.some(row => row.usage.cpu === null) ? null : usage.cpu + active.reduce((sum, row) => sum + row.usage.cpu, 0);
    usage.scope = 'main-listener';
    return { mode: 'shard', current: 'main', usage, shards: [
      { id: 'main', status: 'online', pid: process.pid, rss: sample.rss, uptime: Math.floor(process.uptime()),
        active: sample.active, cpu: sample.cpu, requests: sample.totals.requests, heartbeatAt: at },
      ...peers.map(row => ({ id: row.id, status: online(row, at) ? 'online' : 'unresponsive', pid: row.pid, rss: row.usage.rss,
        cpu: row.usage.cpu, uptime: row.uptime, active: row.usage.active, requests: row.usage.totals.requests, heartbeatAt: row.heartbeatAt })),
    ] };
  }
  function validateMembership(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'Invalid shard request');
    try { validateWorkerId(value.id); } catch { throw new HttpError(422, 'Invalid worker ID'); }
    if (!same(value.identity, identity)) throw new HttpError(409, 'The worker does not share this instance runtime');
  }
  async function control(req, res) {
    if (!isLocal(req) || req.method !== 'POST' || ![`${controlPrefix}/preflight`, `${controlPrefix}/join`, `${controlPrefix}/pulse`].includes(req.url)) {
      req.resume(); return send(res, 404, { error: 'Unknown shard control path' });
    }
    if (typeof req.headers[controlHeader] !== 'string') { req.resume(); return send(res, 401, { error: 'Join credential required' }); }
    const source = (await readBody(req, 16_384)).toString('utf8');
    const nonce = verifyControl(key, req.url, req.headers[controlHeader], source);
    if (!nonce) throw new HttpError(401, 'Invalid join credential');
    const now = Date.now();
    for (const [id, expires] of replay) if (expires <= now) replay.delete(id);
    if (replay.has(nonce)) throw new HttpError(401, 'Invalid or repeated join proof');
    if (replay.size >= 1024) throw new HttpError(503, 'Shard coordination is busy');
    replay.set(nonce, now + 30_000);
    let value;
    try { value = JSON.parse(source); } catch { throw new HttpError(400, 'Invalid shard JSON'); }
    validateMembership(value);
    const reply = result => {
      const payload = JSON.stringify(result);
      res.setHeader(replyHeader, signedReply(key, nonce, payload));
      return send(res, 200, result);
    };
    if (req.url === `${controlPrefix}/preflight`) return reply({ accepted: true });
    if (!validId(value.instance) || !nonnegativeInt(value.port) || value.port < 1 || value.port > 65535 || value.port === req.socket.localPort ||
        !nonnegativeInt(value.pid) || value.pid < 1 || !nonnegativeInt(value.uptime) || !validUsageSample(value.usage)) {
      throw new HttpError(422, 'Invalid worker heartbeat');
    }
    const { id, instance, port, pid, uptime, usage } = value;
    const busy = () => {
      const previous = workers.get(id);
      if (previous && online(previous, Date.now()) && previous.instance !== instance) throw new HttpError(423, 'Worker ID already connected');
    };
    busy();
    const proof = forwardProof(key, id, instance);
    if (req.url === `${controlPrefix}/join`) {
      try {
        await attestListener({ id, instance, port, proof }, key, false);
      } catch { throw new HttpError(422, 'Main could not verify the worker listener'); }
      busy();
      for (const [name, row] of workers) if (!online(row, now) && now - row.heartbeatAt > 3_600_000) workers.delete(name);
      if (!workers.has(id) && workers.size >= maxWorkers) throw new HttpError(503, 'Worker registration capacity reached');
      console.log(`${id} linked (PID ${pid})`);
    } else {
      const previous = workers.get(id);
      if (previous?.instance !== instance || previous.port !== port || previous.pid !== pid) throw new HttpError(404, 'The worker must rejoin');
    }
    workers.set(id, { id, instance, port, pid, uptime, usage, proof, heartbeatAt: Date.now(), available: true });
    return reply(topology());
  }

  const server = createServer(options, (req, res) => {
    if (req.url === controlPrefix || req.url?.startsWith(controlPrefix + '/')) {
      void control(req, res).catch(error => send(res, error instanceof HttpError ? error.status : 500,
        { error: error instanceof HttpError ? error.message : 'Shard coordination failed' }));
      return;
    }
    if (!req.url?.startsWith('/') || req.url.startsWith('//')) return local(req, res);
    const ready = [...workers.values()].filter(worker => online(worker, Date.now()));
    if (!ready.length) return local(req, res);
    const next = ready[cursor % ready.length];
    cursor = (cursor + 1) % ready.length;
    void forwardRequest(req, res, next, key);
  });
  meter.attach(server);
  server.on('close', app.close);
  // Upgrades terminate on the main listener. Workers publish through the shared scan journal.
  server.on('upgrade', app.upgrade);
  server.once('error', error => { console.error(`Could not listen: ${error.code ?? error.name}`); app.close(); process.exitCode = 1; });
  armShutdown(server, app.closeSockets);
  server.listen(config.port, '127.0.0.1', () => announceListener(server.address().port, app.workspaceName(), 'main instance'));
}

export async function runLinkedWorker({ config, deliver, profile, key }) {
  const id = profile.id, instance = randomId(), proof = forwardProof(key, id, instance);
  const identity = await sharedIdentity(config);
  const check = await controlCall(profile.mainUrl, key, 'preflight', { id, identity });
  if (check?.accepted !== true) throw new Error('The main instance did not accept the worker profile');
  let latest = null, joined = false, inFlight = false, timer;
  const topology = () => latest ? { ...latest, current: id } : { mode: 'shard', current: id, shards: [{ id, status: 'starting' }], usage: null };
  const app = createStarterApp({ ...config, deliver, topology, sharedRuntime: true, linkedWorker: true });
  const local = app.handler(), meter = createServerUsage();
  const server = createServer(options, (req, res) => {
    if (!isLocal(req) || !same(req.headers[forwardHeader], proof)) {
      req.resume(); return send(res, 403, { error: 'Requests must come through the main instance' });
    }
    delete req.headers[forwardHeader];
    if (req.method === 'GET' && req.url?.startsWith(`${controlPrefix}/probe?challenge=`)) {
      const challenge = req.url.slice(`${controlPrefix}/probe?challenge=`.length);
      if (validId(challenge)) return send(res, 200, probeProof(key, id, instance, challenge), 'text/plain');
      return send(res, 400, { error: 'Invalid worker challenge' });
    }
    if (req.url === controlPrefix || req.url?.startsWith(controlPrefix + '/')) return send(res, 404, { error: 'Unknown worker control path' });
    return local(req, res);
  });
  meter.attach(server);
  server.on('close', () => { clearInterval(timer); app.close(); });
  server.once('error', error => { console.error(`Worker listener failed: ${error.code ?? error.name}`); clearInterval(timer); app.close(); process.exitCode = 1; });
  armShutdown(server, () => clearInterval(timer));
  async function beat() {
    const listening = server.address();
    if (!listening || inFlight) return;
    inFlight = true;
    try {
      latest = await controlCall(profile.mainUrl, key, joined ? 'pulse' : 'join', { id, instance, identity, port: listening.port,
        pid: process.pid, uptime: Math.floor(process.uptime()), usage: meter.snapshot() });
      if (!joined) console.log(`${id} connected to main instance ${profile.mainUrl}`);
      joined = true;
    } catch (error) {
      if (joined) console.error(`${id} lost its main connection: ${error.message}`);
      joined = false; latest = null;
    } finally { inFlight = false; }
  }
  server.listen(0, '127.0.0.1', () => { void beat(); timer = setInterval(beat, 1000); timer.unref(); });
}
