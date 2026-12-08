import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createStarterApp } from '../../bootstrap/app.mjs';
import { openAccounts } from '../../app/Models/AccountStore.mjs';
import { hashPassword } from '../../app/Services/Credentials.mjs';
import { attr, serve } from '../Support/http.mjs';
import { freshDatabase } from '../Support/fresh-database.mjs';

const formToken = markup => markup.match(/name="_csrf" value="([^"\n]+)"/)?.[1];
function client() {
  const cookies = new Map();
  async function request(base, path, options = {}) {
    const response = await fetch(base + path, { ...options, redirect: 'manual', headers: {
      cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join('; '), ...options.headers,
    } });
    for (const header of response.headers.getSetCookie()) {
      const [name, value] = header.split(';')[0].split('=', 2);
      if (value) cookies.set(name, value); else cookies.delete(name);
    }
    return response;
  }
  async function form(base, path, token, fields = {}) {
    return request(base, path, { method: 'POST', headers: { origin: base, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ _csrf: token, ...fields }) });
  }
  async function login(base, email, password) {
    const login = await request(base, '/login');
    assert.equal(login.status, 200);
    const token = formToken(await login.text());
    assert.ok(token);
    return form(base, '/login', token, { email, password });
  }
  async function action(base, markup, method, updates = []) {
    const response = await request(base, '/_wire/update', { method: 'POST', headers: {
      'content-type': 'application/json', 'x-wire-csrf': attr(markup, 'wire:csrf'),
    }, body: JSON.stringify({ components: [{ snapshot: attr(markup, 'wire:snapshot'), updates, calls: [{ method, args: [] }] }] }) });
    assert.equal(response.status, 200);
    return (await response.json()).components[0];
  }
  return { request, login, form, action, cookies };
}

test('shared maintenance mode lets both roles sign in, blocks member pages and old actions, and lets administrators reopen the workspace', async t => {
  const { filename, cleanup } = await freshDatabase();
  const password = randomBytes(24).toString('base64url');
  const hash = await hashPassword(password);
  const store = openAccounts({ filename });
  try {
    for (const [name, email] of [['Operator', 'operator@example.test'], ['Member', 'member@example.test']]) {
      const account = store.register({ name, email, hash });
      store.verifyEmail(store.issueToken(account.id, 'verify'), account.id);
      if (name === 'Operator') store.grantAdmin(account.id, account.email);
    }
  } finally { store.close(); }
  const settings = { database: filename, secret: randomBytes(32) };
  const a = createStarterApp(settings), b = createStarterApp(settings);
  const first = await serve(t, a.handler()), second = await serve(t, b.handler());
  t.after(async () => { a.close(); b.close(); await cleanup(); });
  const operator = client(), preexisting = client();
  assert.equal((await operator.login(first, 'operator@example.test', password)).headers.get('location'), '/dashboard');
  assert.equal((await preexisting.login(second, 'member@example.test', password)).headers.get('location'), '/dashboard');
  assert.equal((await preexisting.request(second, '/admin/maintenance')).status, 403);
  const prior = await preexisting.request(second, '/dashboard');
  assert.equal(prior.status, 200);
  const oldDashboard = await prior.text();
  const panel = await operator.request(first, '/admin/maintenance');
  assert.equal(panel.status, 200);
  const initial = await panel.text();
  assert.ok(initial.includes('data-maintenance-state="off"'));
  const note = 'Updating <services>.';
  const turnOn = await operator.action(first, initial, 'save', [['enabled', true], ['message', note]]);
  assert.ok(turnOn.html?.includes('data-maintenance-state="on"'));
  assert.equal((await preexisting.request(second, '/dashboard')).headers.get('location'), '/maintenance');
  assert.equal((await preexisting.action(second, oldDashboard, '$refresh')).error?.status, 503);
  assert.equal((await preexisting.request(second, '/_wire/download/AAAAAAAAAAAAAAAAAAAAAAAA')).status, 503);
  assert.equal((await preexisting.request(second, '/_wire/upload', { method: 'POST' })).status, 503);
  assert.equal((await client().request(second, '/maintenance')).headers.get('location'), '/login');
  const member = client();
  const signedIn = await member.login(second, 'member@example.test', password);
  assert.equal(signedIn.status, 303);
  assert.equal(signedIn.headers.get('location'), '/maintenance');
  assert.ok(member.cookies.has('wire_auth'));
  const notice = await member.request(second, '/maintenance');
  assert.equal(notice.status, 503);
  assert.equal(notice.headers.get('retry-after'), '60');
  assert.equal(notice.headers.get('cache-control'), 'no-store');
  const noticeHtml = await notice.text();
  assert.ok(noticeHtml.includes('Updating &lt;services&gt;.') && !noticeHtml.includes('Workspace navigation'));
  assert.equal((await member.form(second, '/logout', formToken(noticeHtml))).headers.get('location'), '/login');
  assert.equal(member.cookies.has('wire_auth'), false);
  const secondAdmin = client();
  const launched = await secondAdmin.login(second, 'operator@example.test', password);
  assert.equal(launched.headers.get('location'), '/dashboard');
  assert.equal((await secondAdmin.request(second, '/dashboard')).status, 200);
  assert.equal((await secondAdmin.request(second, '/admin')).status, 200);
  const controls = await secondAdmin.request(second, '/admin/maintenance');
  assert.equal(controls.status, 200);
  const reopens = await secondAdmin.action(second, await controls.text(), 'save', [['enabled', false]]);
  assert.ok(reopens.html?.includes('data-maintenance-state="off"'));
  assert.equal((await preexisting.request(first, '/dashboard')).status, 200);
  assert.equal((await preexisting.request(first, '/maintenance')).headers.get('location'), '/dashboard');
  const raw = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.deepEqual(raw.prepare("SELECT action FROM admin_activity WHERE action LIKE 'maintenance.%' ORDER BY id").all().map(row => row.action),
      ['maintenance.enabled', 'maintenance.disabled']);
  } finally { raw.close(); }
});
