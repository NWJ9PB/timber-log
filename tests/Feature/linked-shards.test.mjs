import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { dirname, join, resolve } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { WebSocket } from 'ws';
import { openAccounts } from '../../app/Models/AccountStore.mjs';
import { freshDatabase } from '../Support/fresh-database.mjs';
import { attr } from '../Support/http.mjs';

const consoleEntry = resolve('routes/console.mjs');
const serverEntry = resolve('public/index.mjs');
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(WIRE_|TICKETING_|PORT$|NODE_ENV$|PUBLIC_ORIGIN$|SMTP_URL$|MAIL_FROM$)/.test(key)));
const setup = (root, args, overrides = {}) => spawnSync(process.execPath, [consoleEntry, 'app:install', ...args], {
  cwd: root, env: { ...cleanEnv, ...overrides }, encoding: 'utf8', timeout: 14_000,
});

async function until(probe, limit = 12_000) {
  const stop = Date.now() + limit;
  while (Date.now() < stop) {
    const value = await probe();
    if (value) return value;
    await delay(125);
  }
  throw new Error('Did not observe the expected instance state');
}

function launch(root, env, args = []) {
  const child = spawn(process.execPath, [serverEntry, ...args], { cwd: root, env: { ...cleanEnv, ...env }, stdio: ['ignore','pipe','pipe'] });
  let out = '';
  child.stdout.on('data', value => { out = (out + value).slice(-5000); });
  child.stderr.on('data', value => { out = (out + value).slice(-5000); });
  const closed = new Promise(resolve => child.once('close', resolve));
  return { child, log: () => out, async stop() { if (child.exitCode == null && child.signalCode == null) child.kill(); await closed; } };
}

const installation = root => join(root, 'storage', 'app', 'private', 'installation.json');
const profile = (root, id) => join(root, 'storage', 'app', 'private', 'workers', `${id}.json`);

test('setup without a shard choice installs standalone without a join credential', async t => {
  const { filename, cleanup } = await freshDatabase();
  t.after(cleanup);
  const root = dirname(filename);
  const result = setup(root, []);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(await readFile(installation(root), 'utf8')).mode, 'single');
  await assert.rejects(readFile(join(dirname(installation(root)), 'shard-join.key')), { code: 'ENOENT' });
});

test('a previously installed worker cannot initialize the main database payment mode', async t => {
  const { filename, cleanup } = await freshDatabase();
  const root = dirname(filename), env = { PORT: '0', WIRE_DATABASE: filename };
  let main, worker, db;
  t.after(async () => { await worker?.stop(); await main?.stop(); db?.close(); await cleanup(); });
  const installed = setup(root, ['--mode', 'main'], env);
  assert.equal(installed.status, 0, installed.stderr);
  main = launch(root, env);
  const base = await until(() => main.log().match(/^Listening on (http:\/\/127\.0\.0\.1:\d+) .* \(main instance\)/m)?.[1]);
  const profile = setup(root, ['--mode', 'worker', '--main-url', base, '--worker-id', 'mode-drift'], env);
  assert.equal(profile.status, 0, profile.stderr);
  db = new DatabaseSync(filename, { readOnly: true });
  const binding = db.prepare('SELECT mode FROM ticketing_stripe_mode WHERE id = 1');
  assert.equal(binding.get(), undefined);
  worker = launch(root, { ...env, TICKETING_STRIPE_SECRET_KEY: 'sk_test_worker_fixture',
    TICKETING_STRIPE_WEBHOOK_SECRET: 'whsec_worker_fixture' }, ['--worker', 'mode-drift']);
  await until(() => worker.child.exitCode !== null || binding.get(), 5000);
  assert.equal(binding.get(), undefined, 'rejected workers cannot bind an unconfigured database');
  await worker.stop();
  assert.notEqual(worker.child.exitCode, 0);
  assert.match(worker.log(), /Worker and main must use the same database, signing key and runtime configuration/);
  assert.equal((await fetch(`${base}/tickets`)).status, 200);
});

test('a worker rejected by the main cannot initialize its database schema', async t => {
  const { filename, cleanup } = await freshDatabase();
  const root = dirname(filename), env = { PORT: '0', WIRE_DATABASE: filename };
  let main, worker, db;
  t.after(async () => { await worker?.stop(); await main?.stop(); db?.close(); await cleanup(); });
  const installed = setup(root, ['--mode', 'main'], env);
  assert.equal(installed.status, 0, installed.stderr);
  main = launch(root, env);
  const base = await until(() => {
    if (main.child.exitCode != null) throw new Error(main.log());
    return main.log().match(/^Listening on (http:\/\/127\.0\.0\.1:\d+) .* \(main instance\)/m)?.[1];
  });
  const joined = setup(root, ['--mode', 'worker', '--main-url', base, '--worker-id', 'database-drift'], env);
  assert.equal(joined.status, 0, joined.stderr);

  const otherDatabase = join(root, 'worker.sqlite');
  new DatabaseSync(otherDatabase).close();
  db = new DatabaseSync(otherDatabase, { readOnly: true });
  const schema = db.prepare('SELECT COUNT(*) AS count FROM sqlite_schema');
  worker = launch(root, { ...env, WIRE_DATABASE: otherDatabase }, ['--worker', 'database-drift']);
  await until(() => worker.child.exitCode !== null || schema.get().count > 0);
  assert.equal(schema.get().count, 0, 'a rejected worker must not initialize the database schema');
  await worker.stop();
  assert.equal(worker.child.exitCode, 1, worker.log());
  assert.match(worker.log(), /Worker and main must use the same database, signing key and runtime configuration/);
});

test('worker setup authenticates to the main instance and separate worker processes serve app traffic', async t => {
  const { filename, cleanup } = await freshDatabase();
  const root = dirname(filename);
  const env = { PORT: '0', WIRE_DATABASE: filename, TICKETING_STRIPE_SECRET_KEY: 'sk_test_link_fixture', TICKETING_STRIPE_WEBHOOK_SECRET: 'whsec_link_fixture' };
  let main, worker, second;
  t.after(async () => { await second?.stop(); await worker?.stop(); await main?.stop(); await cleanup(); });
  const installed = setup(root, ['--mode', 'main'], env);
  assert.equal(installed.status, 0, installed.stderr);
  const savedMain = await readFile(installation(root), 'utf8');
  assert.equal(JSON.parse(savedMain).mode, 'main');
  const store = openAccounts({ filename });
  let issued, gate, code;
  try {
    const admin = store.register({ name: 'Shard operator', email: 'link@example.test', hash: 'not-a-password' });
    store.verifyEmail(store.issueToken(admin.id, 'verify'), admin.id);
    store.grantAdmin(admin.id, admin.email);
    issued = store.startSession(admin.id);
    store.admin.forSession(store.session(issued.token).id).saveSettings({ name: 'Linked Workspace', registrationOpen: true });
    const startsAt = new Date(Date.now() + 3_600_000).toISOString().slice(0, 16);
    const show = store.ticketing.createEvent(admin.id, { title: 'Linked show', venue: 'Fixture hall', startsAt,
      mode: 'general', capacity: '5', price: '0', currency: 'PHP' });
    [gate] = store.ticketing.manage(admin.id).find(event => event.id === show.id).gates;
    const order = store.ticketing.reserve(admin.id, show.id, { quantity: '1' });
    store.ticketing.claimFree(admin.id, order.id);
    const [ticket] = store.ticketing.order(admin.id, order.id).tickets;
    ({ code } = store.ticketing.ticket(admin.id, ticket.id));
  } finally { store.close(); }
  main = launch(root, env);
  const base = await until(() => {
    if (main.child.exitCode != null) throw new Error(main.log());
    return main.log().match(/^Listening on (http:\/\/127\.0\.0\.1:\d+) · Linked Workspace \(main instance\)/m)?.[1];
  });
  const auth = `wire_auth=${issued.token}`;
  const get = (path, cookie = auth) => fetch(base + path, { headers: { cookie, connection: 'close' }, redirect: 'manual', signal: AbortSignal.timeout(4000) });
  const initial = await get('/admin');
  assert.equal(initial.status, 200);
  const mainMarkup = await initial.text();
  assert.equal(attr(mainMarkup, 'data-current-shard'), 'main');
  const unauthenticated = await get('/_wire_cluster/preflight', '');
  assert.notEqual(unauthenticated.status, 200);
  await unauthenticated.body?.cancel();
  const wrongKey = join(root, 'wrong.key');
  await writeFile(wrongKey, randomBytes(32).toString('hex'));
  const badKey = setup(root, ['--mode','worker','--main-url',base,'--worker-id','bad-key','--join-key-file',wrongKey], env);
  assert.notEqual(badKey.status, 0);
  assert.match(badKey.stderr, /join credential/i);
  await assert.rejects(readFile(profile(root, 'bad-key')), { code: 'ENOENT' });
  const unsafe = setup(root, ['--mode','worker','--main-url','http://example.test:3000','--worker-id','outside'], env);
  assert.notEqual(unsafe.status, 0);
  assert.match(unsafe.stderr, /loopback/i);
  const other = join(root, 'wrong.sqlite');
  openAccounts({ filename: other }).close();
  const mismatched = setup(root, ['--mode','worker','--main-url',base,'--worker-id','wrong-db'], { ...env, WIRE_DATABASE: other });
  assert.notEqual(mismatched.status, 0);
  assert.match(mismatched.stderr, /same database/i);
  await assert.rejects(readFile(profile(root, 'wrong-db')), { code: 'ENOENT' });
  const differentProvider = setup(root, ['--mode','worker','--main-url',base,'--worker-id','wrong-ticketing'], {
    ...env, TICKETING_STRIPE_WEBHOOK_SECRET: 'whsec_other_link_fixture',
  });
  assert.notEqual(differentProvider.status, 0, 'a worker with different webhook settings must be rejected');
  assert.match(differentProvider.stderr, /same .*runtime configuration/i);
  await assert.rejects(readFile(profile(root, 'wrong-ticketing')), { code: 'ENOENT' });
  const joined = setup(root, ['--mode','worker','--main-url',base,'--worker-id','shard-east'], env);
  assert.equal(joined.status, 0, joined.stderr);
  assert.equal(await readFile(installation(root), 'utf8'), savedMain);
  assert.equal(JSON.parse(await readFile(profile(root, 'shard-east'), 'utf8')).mainUrl, base);
  worker = launch(root, env, ['--worker', 'shard-east']);
  const markup = await until(async () => {
    if (worker.child.exitCode != null) throw new Error(worker.log());
    const response = await get('/admin');
    if (response.status === 502 || response.status === 503) { await response.body?.cancel(); return null; }
    assert.equal(response.status, 200);
    const html = await response.text();
    return attr(html, 'data-current-shard') === 'shard-east' && html.includes('data-shard-status="online" data-shard-pid="' + worker.child.pid + '"') ? html : null;
  });
  assert.notEqual(main.child.pid, worker.child.pid);
  const cookie = [auth, ...initial.headers.getSetCookie().map(value => value.split(';')[0])].join('; ');
  const updated = await fetch(base+'/_wire/update', { method:'POST', headers:{ cookie, 'content-type':'application/json', 'x-wire-csrf':attr(mainMarkup,'wire:csrf') },
    body: JSON.stringify({ components:[{ snapshot:attr(mainMarkup,'wire:snapshot'), calls:[{ method:'$refresh' }] }] }) });
  assert.equal(updated.status,200);
  const update = (await updated.json()).components[0];
  assert.equal(attr(update.html,'data-current-shard'),'shard-east');
  assert.ok(markup.includes('Server status'));
  const gatePath = `/tickets/events/${gate.eventId}/gates/${gate.id}`, liveUrl = new URL(`${gatePath}/live`, base);
  liveUrl.protocol = 'ws:';
  const monitor = new WebSocket(liveUrl, { origin: base, headers: { Cookie: auth }, handshakeTimeout: 4500 });
  monitor.on('error', () => {});
  t.after(() => monitor.terminate());
  const [initialFrame] = await once(monitor, 'message', { signal: AbortSignal.timeout(7000) });
  assert.deepEqual(JSON.parse(String(initialFrame)), { type: 'snapshot', admitted: 0, scan: null });
  const scanner = await get(`${gatePath}/scanner`);
  assert.equal(scanner.status, 200);
  const form = (await scanner.text()).match(/name="_csrf" value="([^"]+)"/)?.[1];
  const nonce = scanner.headers.getSetCookie().find(value => value.startsWith('wire_form='))?.split(';')[0];
  assert.ok(form && nonce);
  const nextFrame = once(monitor, 'message', { signal: AbortSignal.timeout(7000) });
  const scanned = await fetch(base + `${gatePath}/scan`, { method: 'POST', headers: { cookie: `${auth}; ${nonce}`, origin: base,
    'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: new URLSearchParams({ _csrf: form, code }) });
  assert.equal(scanned.status, 200);
  const outcome = await scanned.json(), [push] = await nextFrame, snapshot = JSON.parse(String(push));
  assert.equal(snapshot.admitted, 1);
  assert.equal(snapshot.scan.id, outcome.id);
  assert.equal(snapshot.scan.outcome, 'admitted');
  monitor.close();
  const west = setup(root, ['--mode','worker','--main-url',base,'--worker-id','shard-west'], env);
  assert.equal(west.status, 0, west.stderr);
  second = launch(root, env, ['--worker', 'shard-west']);
  const reporters = new Set();
  await until(async () => {
    if (second.child.exitCode != null) throw new Error(second.log());
    const response = await get('/admin', cookie);
    if (response.status === 502 || response.status === 503) { await response.body?.cancel(); return false; }
    assert.equal(response.status, 200);
    reporters.add(attr(await response.text(), 'data-current-shard'));
    return reporters.has('shard-east') && reporters.has('shard-west');
  });
  await worker.stop();
  await until(async () => {
    const response = await get('/admin', cookie);
    if (response.status === 502 || response.status === 503) { await response.body?.cancel(); return false; }
    assert.equal(response.status, 200);
    const html = await response.text();
    return attr(html, 'data-current-shard') === 'shard-west' && html.includes('data-shard-id="shard-east" data-shard-status="unresponsive"');
  });
  await second.stop();
  await until(async () => {
    const response = await get('/admin', cookie);
    if (response.status === 502 || response.status === 503) { await response.body?.cancel(); return null; }
    assert.equal(response.status, 200);
    const html = await response.text();
    return attr(html, 'data-current-shard') === 'main' && html.includes('data-shard-id="shard-east" data-shard-status="unresponsive"');
  });
});

test('linked workers agree on the API proxy configuration and retain verified ingress', async t => {
  const { filename, cleanup } = await freshDatabase();
  const root = dirname(filename), ingressKey = randomBytes(32).toString('hex');
  const env = { PORT: '0', WIRE_DATABASE: filename, PUBLIC_ORIGIN: 'https://localhost', WIRE_API_PROXY_SECRET: ingressKey };
  let main, worker;
  t.after(async () => { await worker?.stop(); await main?.stop(); await cleanup(); });
  const installed = setup(root, ['--mode', 'main'], env);
  assert.equal(installed.status, 0, installed.stderr);
  const store = openAccounts({ filename });
  let session, access;
  try {
    const user = store.register({ name: 'API operator', email: 'operator@example.test', hash: 'fixture-only' });
    store.verifyEmail(store.issueToken(user.id, 'verify'), user.id);
    store.grantAdmin(user.id, user.email);
    session = store.startSession(user.id);
    access = store.apiTokens.issue(store.session(session.token), 'fixture-only', { name: 'Fixture', expiresIn: '7', account: 'yes' });
  } finally { store.close(); }
  main = launch(root, env);
  const base = await until(() => {
    if (main.child.exitCode != null) throw new Error(main.log());
    return main.log().match(/^Listening on (http:\/\/127\.0\.0\.1:\d+) .* \(main instance\)/m)?.[1];
  });
  const get = (path, headers = {}) => fetch(base + path, { headers: { connection: 'close', ...headers }, redirect: 'manual', signal: AbortSignal.timeout(4000) });
  const verified = { 'x-wire-api-proxy': ingressKey, 'x-forwarded-proto': 'https', 'x-forwarded-for': '2001:db8::21' };
  const integration = { authorization: `Bearer ${access.secret}` };
  const assertIngress = async () => {
    const denied = await get('/api/v1/me', integration);
    assert.equal(denied.status, 403);
    await denied.body?.cancel();
    const allowed = await get('/api/v1/me', { ...integration, ...verified });
    assert.equal(allowed.status, 200);
    assert.equal((await allowed.json()).data.email, 'operator@example.test');
  };
  await assertIngress();
  const setupWorker = id => ['--mode', 'worker', '--main-url', base, '--worker-id', id];
  const mismatch = setup(root, setupWorker('wrong-proxy'), { ...env, WIRE_API_PROXY_SECRET: randomBytes(32).toString('hex') });
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /same .*runtime configuration/i);
  await assert.rejects(readFile(profile(root, 'wrong-proxy')), { code: 'ENOENT' });
  const joined = setup(root, setupWorker('api-worker'), env);
  assert.equal(joined.status, 0, joined.stderr);
  worker = launch(root, env, ['--worker', 'api-worker']);
  await until(async () => {
    if (worker.child.exitCode != null) throw new Error(worker.log());
    const response = await get('/admin', { cookie: `__Host-wire_auth=${session.token}` });
    const html = await response.text();
    return response.status === 200 && attr(html, 'data-current-shard') === 'api-worker';
  });
  assert.notEqual(worker.child.pid, main.child.pid);
  await assertIngress();
});
