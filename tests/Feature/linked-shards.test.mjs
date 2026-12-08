import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { openAccounts } from '../../app/Models/AccountStore.mjs';
import { freshDatabase } from '../Support/fresh-database.mjs';
import { attr } from '../Support/http.mjs';

const consoleEntry = resolve('routes/console.mjs');
const serverEntry = resolve('public/index.mjs');
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(WIRE_|PORT$|NODE_ENV$|PUBLIC_ORIGIN$|SMTP_URL$|MAIL_FROM$)/.test(key)));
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

test('worker setup authenticates to the main instance and separate worker processes serve app traffic', async t => {
  const { filename, cleanup } = await freshDatabase();
  const root = dirname(filename);
  const env = { PORT: '0', WIRE_DATABASE: filename };
  let main, worker, second;
  t.after(async () => { await second?.stop(); await worker?.stop(); await main?.stop(); await cleanup(); });
  const installed = setup(root, ['--mode', 'main'], env);
  assert.equal(installed.status, 0, installed.stderr);
  const savedMain = await readFile(installation(root), 'utf8');
  assert.equal(JSON.parse(savedMain).mode, 'main');
  const store = openAccounts({ filename });
  let issued;
  try {
    const admin = store.register({ name: 'Shard operator', email: 'link@example.test', hash: 'not-a-password' });
    store.verifyEmail(store.issueToken(admin.id, 'verify'), admin.id);
    store.grantAdmin(admin.id, admin.email);
    issued = store.startSession(admin.id);
    store.admin.forSession(store.session(issued.token).id).saveSettings({ name: 'Linked Workspace', registrationOpen: true });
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
