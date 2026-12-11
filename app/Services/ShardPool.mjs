import cluster from 'node:cluster';
import { createUsageLedger, validUsageSample } from './ServerUsage.mjs';
import { announceListener } from './ListenerAnnouncement.mjs';

const heartbeatMs = 1000;
const staleMs = 6000;
const timeoutMs = 15_000;
const startupTimeoutMs = 30_000;

export function runShardPool({ shards, port, database, workspaceName }) {
  cluster.schedulingPolicy = cluster.SCHED_RR;
  const slots = Array.from({ length: shards }, (_, index) => ({ id: `shard-${index + 1}`, worker: null, timer: null,
    born: 0, attempts: 0, heartbeat: null, respawn: false }));
  const beginning = Date.now();
  const usage = createUsageLedger();
  let shuttingDown = false, announced = false, forceTimer;

  function entries(now) {
    return slots.map(slot => {
      const pulse = slot.heartbeat;
      const status = shuttingDown ? 'stopped' : !slot.worker || slot.respawn ? 'restarting' : !pulse ? 'starting' :
        now - pulse.heartbeatAt > staleMs ? 'unresponsive' : 'online';
      return { id: slot.id, status, pid: slot.worker?.process.pid ?? null, rss: pulse?.rss ?? null,
        uptime: pulse?.uptime ?? null, active: pulse?.active ?? null, heartbeatAt: pulse?.heartbeatAt ?? null,
        cpu: pulse?.usage.cpu ?? null, requests: pulse?.usage.totals.requests ?? null };
    });
  }
  function publish() {
    const now = Date.now(), roster = entries(now);
    const summary = usage.summarize(slots.map((slot, index) => ({ row: slot.heartbeat?.usage, online: roster[index].status === 'online' })), now);
    for (const { worker } of slots) if (worker?.isConnected()) worker.send({ type: 'wire:roster', roster, usage: summary }, () => {});
    if (!announced && !shuttingDown && roster.every(row => row.status === 'online')) {
      const ports = new Set(slots.map(slot => slot.heartbeat.port));
      if (ports.size !== 1) {
        console.error('Shard workers did not bind the same listener'); process.exitCode = 1; stop(); return;
      }
      announced = true;
      announceListener(ports.values().next().value, workspaceName, `${shards} shards`);
    }
  }
  function finish() {
    if (!shuttingDown || slots.some(slot => slot.worker)) return;
    clearTimeout(forceTimer);
    if (process.connected) process.disconnect();
  }
  function spawn(slot, index) {
    slot.timer = null;
    if (shuttingDown) return;
    const worker = cluster.fork({ WIRE_CLUSTER_SLOT: String(index + 1), WIRE_MODE: 'shard', WIRE_SHARDS: String(shards),
      WIRE_DATABASE: database, PORT: String(port) });
    slot.worker = worker; slot.born = Date.now(); slot.heartbeat = null; slot.respawn = false;
    worker.on('message', message => {
      if (slot.worker !== worker || message?.type !== 'wire:heartbeat' || shuttingDown) return;
      const { port: listeningPort, uptime, usage: sample } = message;
      if (!Number.isSafeInteger(listeningPort) || listeningPort < 1 || listeningPort > 65535 ||
          !Number.isSafeInteger(uptime) || uptime < 0 || !validUsageSample(sample)) return;
      if (!slot.heartbeat) console.log(`${slot.id} online (PID ${worker.process.pid})`);
      slot.attempts = 0;
      slot.heartbeat = { port: listeningPort, rss: sample.rss, uptime, active: sample.active, usage: sample, heartbeatAt: Date.now() };
      publish();
    });
    worker.on('error', error => console.error(`${slot.id} worker error: ${error.code ?? error.name}`));
    worker.once('exit', (code, signal) => {
      if (slot.worker !== worker) return;
      usage.retire(slot.heartbeat?.usage);
      slot.heartbeat = null;
      slot.worker = null;
      if (shuttingDown) { finish(); return; }
      console.error(`${slot.id} exited (${signal ?? code}); restarting`);
      slot.timer = setTimeout(() => spawn(slot, index), Math.min(5000, 400 * 2 ** Math.min(slot.attempts++, 4)));
      publish();
    });
  }
  function stop() {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(watch);
    for (const slot of slots) {
      clearTimeout(slot.timer);
      if (slot.worker?.isConnected()) slot.worker.send({ type: 'wire:shutdown' }, () => {});
    }
    forceTimer = setTimeout(() => {
      for (const slot of slots) if (slot.worker && !slot.worker.isDead()) slot.worker.kill('SIGKILL');
    }, 3500);
    forceTimer.unref();
    finish();
  }

  const watch = setInterval(() => {
    const now = Date.now();
    if (!announced && now - beginning > startupTimeoutMs) {
      console.error('Shard pool did not become ready'); process.exitCode = 1; stop(); return;
    }
    for (const slot of slots) {
      if (!slot.worker || slot.respawn || now - (slot.heartbeat?.heartbeatAt ?? slot.born) <= timeoutMs) continue;
      slot.respawn = true;
      console.error(`${slot.id} missed its heartbeat; replacing worker`);
      slot.worker.kill('SIGKILL');
    }
    publish();
  }, heartbeatMs);
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.once('disconnect', stop);
  process.on('message', message => { if (message?.type === 'wire:shutdown') stop(); });
  slots.forEach(spawn);
}

export function attachShardWorker({ slot, shards, server, meter, beforeClose }) {
  if (!cluster.isWorker || !Number.isSafeInteger(slot) || slot < 1 || slot > shards) throw new Error('Invalid shard worker slot');
  const current = `shard-${slot}`;
  let roster = Array.from({ length: shards }, (_, index) => ({ id: `shard-${index + 1}`, status: 'starting' }));
  let timer, force, usage = null, stopping = false;
  function beat() {
    const address = server.address();
    if (stopping || !process.connected || !address) return;
    process.send({ type: 'wire:heartbeat', port: address.port, usage: meter.snapshot(),
      uptime: Math.floor(process.uptime()) }, () => {});
  }
  function stop() {
    if (stopping) return;
    stopping = true;
    clearInterval(timer);
    beforeClose?.();
    force = setTimeout(() => server.closeAllConnections(), 3000);
    force.unref();
    server.close(() => { clearTimeout(force); if (process.connected) process.disconnect(); });
  }
  process.on('message', message => {
    if (message?.type === 'wire:roster' && Array.isArray(message.roster)) { roster = message.roster; usage = message.usage; }
    else if (message?.type === 'wire:shutdown') stop();
  });
  process.once('disconnect', stop);
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  server.once('listening', () => { beat(); timer = setInterval(beat, heartbeatMs); timer.unref(); });
  server.once('close', () => clearInterval(timer));
  return () => ({ mode: 'shard', current, shards: roster, usage });
}
