import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { openAccounts } from '../../app/Models/AccountStore.mjs';
import { freshDatabase } from '../Support/fresh-database.mjs';
import { attr } from '../Support/http.mjs';
import test from 'node:test';

async function until(probe, limit = 15_000) {
  const end = Date.now() + limit;
  while (Date.now() < end) {
    const result = await probe();
    if (result) return result;
    await delay(125);
  }
  throw new Error('Runtime did not report the expected state');
}
const rows = html => [...html.matchAll(/data-shard-id="(shard-\d+)" data-shard-status="([^\"]+)" data-shard-pid="(\d+)"/g)]
  .map(match => ({ id: match[1], state: match[2], pid: Number(match[3]) }));

test('the real shard pool routes authenticated requests to two workers and replaces a failed instance', async t => {
  const { filename, cleanup } = await freshDatabase();
  const db = openAccounts({ filename });
  let login;
  try {
    const admin = db.register({ name: 'Shard Operator', email: 'pool@example.test', hash: 'not-a-password' });
    db.verifyEmail(db.issueToken(admin.id, 'verify'), admin.id);
    db.grantAdmin(admin.id, admin.email);
    login = db.startSession(admin.id);
  } finally { db.close(); }
  const child = spawn(process.execPath, ['public/index.mjs'], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { ...process.env, NODE_ENV: 'test', PORT: '0', WIRE_DATABASE: filename, WIRE_SECRET: randomBytes(32).toString('hex'),
      SMTP_URL: '', PUBLIC_ORIGIN: '', WIRE_MODE: 'shard', WIRE_SHARDS: '2' } });
  let stdout = '', stderr = '';
  child.stdout.on('data', value => { stdout = (stdout + value).slice(-8000); });
  child.stderr.on('data', value => { stderr = (stderr + value).slice(-8000); });
  const stopped = new Promise(resolve => child.once('close', resolve));
  t.after(async () => {
    try {
      if (child.connected) child.send({ type: 'wire:shutdown' });
      const ended = await Promise.race([stopped.then(() => true), delay(4000, false, { ref: false })]);
      if (!ended) { child.kill(); await stopped; }
    } finally { await cleanup(); }
  });
  const base = await until(() => {
    if (child.exitCode != null) throw new Error(`Shard startup failed: ${stderr}`);
    return stdout.match(/^Listening on (http:\/\/127\.0\.0\.1:\d+) · /m)?.[1];
  });
  const auth = `wire_auth=${login.token}`;
  const guest = await fetch(base + '/admin', { redirect: 'manual' });
  assert.equal(guest.status, 303);
  const get = async (cookie = auth, phase = 'steady-state traffic', timeout = 4000) => {
    const response = await fetch(base + '/admin', { headers: { cookie, connection: 'close' }, signal: AbortSignal.timeout(timeout) })
      .catch(error => { throw new Error(`No admin response during ${phase}. ${stderr.trim()}`, { cause: error }); });
    assert.equal(response.status, 200);
    return { html: await response.text(), response };
  };
  const first = await get();
  assert.equal(attr(first.html, 'data-runtime-mode'), 'shard');
  const cookie = [auth, ...first.response.headers.getSetCookie().map(value => value.split(';')[0])].join('; ');
  const seen = new Set();
  const cohort = await until(async () => {
    const { html } = await get(cookie);
    seen.add(attr(html, 'data-current-shard'));
    const status = rows(html);
    return status.length === 2 && status.every(row => row.state === 'online') && seen.has('shard-1') && seen.has('shard-2') ? status : null;
  });
  assert.notEqual(cohort[0].pid, cohort[1].pid);
  assert.ok(cohort.every(row => row.pid !== child.pid));
  const initial = attr(first.html, 'data-current-shard');
  const crossed = await until(async () => {
    const response = await fetch(base + '/_wire/update', { method: 'POST', headers: { cookie, connection: 'close',
      'content-type': 'application/json', 'x-wire-csrf': attr(first.html, 'wire:csrf') },
    body: JSON.stringify({ components: [{ snapshot: attr(first.html, 'wire:snapshot'), calls: [{ method: '$refresh' }] }] }) });
    assert.equal(response.status, 200);
    const result = (await response.json()).components[0];
    assert.ok(result.html?.includes('Server status'));
    const serving = attr(result.html, 'data-current-shard');
    return serving && serving !== initial ? serving : null;
  });
  assert.ok(['shard-1', 'shard-2'].includes(crossed));
  const form = await fetch(base + '/register', { headers: { connection: 'close' } });
  const formCookie = form.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const csrf = (await form.text()).match(/name="_csrf" value="([^"\n]+)"/)?.[1];
  assert.ok(csrf && formCookie);
  const password = randomBytes(20).toString('base64url');
  const registered = await fetch(base + '/register', { method: 'POST', redirect: 'manual', headers: { cookie: formCookie,
    connection: 'close', origin: base, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({
    _csrf: csrf, name: 'Shard Member', email: 'shard-member@example.test', password, confirmation: password,
  }) });
  assert.equal(registered.status, 303);
  const memberCookie = [formCookie, ...registered.headers.getSetCookie().map(value => value.split(';')[0])].join('; ');
  for (let i = 0; i < 3; i++) {
    const inbox = await fetch(base + '/dev/mail', { headers: { cookie: memberCookie, connection: 'close' } });
    assert.equal(inbox.status, 200);
    assert.ok((await inbox.text()).includes('Verify email address'));
  }
  const modulePage = await fetch(base + '/admin/modules', { headers: { cookie, connection: 'close' } });
  assert.equal(modulePage.status, 200);
  const moduleMarkup = await modulePage.text();
  const toggleSystem = async enabled => {
    const response = await fetch(base + '/_wire/update', { method: 'POST', headers: { cookie, connection: 'close',
      'content-type': 'application/json', 'x-wire-csrf': attr(moduleMarkup, 'wire:csrf') },
    body: JSON.stringify({ components: [{ snapshot: attr(moduleMarkup, 'wire:snapshot'), calls: [{ method: 'setEnabled', args: ['system', enabled] }] }] }) });
    assert.equal(response.status, 200);
    assert.ok((await response.json()).components[0].effects?.redirect);
  };
  await toggleSystem(false);
  for (let i = 0; i < 4; i++) {
    const disabled = await fetch(base + '/admin/system', { headers: { cookie, connection: 'close' } });
    assert.equal(disabled.status, 404);
    await disabled.body?.cancel();
  }
  await toggleSystem(true);
  const enabled = await fetch(base + '/admin/system', { headers: { cookie, connection: 'close' } });
  assert.equal(enabled.status, 200);
  await enabled.body?.cancel();
  const maintenancePage = await fetch(base + '/admin/maintenance', { headers: { cookie, connection: 'close' } });
  assert.equal(maintenancePage.status, 200);
  const maintenanceMarkup = await maintenancePage.text();
  const setMaintenance = async enabled => {
    const response = await fetch(base + '/_wire/update', { method: 'POST', headers: { cookie, connection: 'close',
      'content-type': 'application/json', 'x-wire-csrf': attr(maintenanceMarkup, 'wire:csrf') },
    body: JSON.stringify({ components: [{ snapshot: attr(maintenanceMarkup, 'wire:snapshot'),
      updates: [['enabled', enabled]], calls: [{ method: 'save' }] }] }) });
    assert.equal(response.status, 200);
    assert.ok((await response.json()).components[0].html?.includes(`data-maintenance-state="${enabled ? 'on' : 'off'}"`));
  };
  await setMaintenance(true);
  for (let i = 0; i < 4; i++) {
    const paused = await fetch(base + '/maintenance', { headers: { cookie: memberCookie, connection: 'close' } });
    assert.equal(paused.status, 503);
    await paused.body?.cancel();
  }
  assert.ok((await get(cookie)).html.includes('Maintenance mode is active.'));
  await setMaintenance(false);
  const requestTotal = await until(async () => {
    const { html } = await get(cookie);
    const total = Number(attr(html, 'data-usage-requests'));
    return total > 0 && Number(attr(html, 'data-usage-rx')) > 0 && Number(attr(html, 'data-usage-tx')) > 0 ? total : null;
  }, 4000);
  process.kill(cohort[0].pid);
  await until(() => stderr.includes(`${cohort[0].id} exited`));
  const replacement = await until(async () => {
    let html;
    try { ({ html } = await get(cookie, 'worker replacement', 1250)); }
    catch (error) {
      const transport = error.cause;
      if (transport?.name === 'TimeoutError' || ['ECONNRESET', 'ECONNREFUSED', 'UND_ERR_SOCKET'].includes(transport?.cause?.code)) return null;
      throw error;
    }
    const list = rows(html);
    return list.length === 2 && list.every(row => row.state === 'online') && Number(attr(html, 'data-usage-requests')) >= requestTotal &&
      list.find(row => row.id === cohort[0].id && row.pid !== cohort[0].pid);
  });
  assert.notEqual(replacement.pid, cohort[0].pid);
});
