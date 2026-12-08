import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { parse } from 'parse5';
import { serve, attr, payload } from '../Support/http.mjs';

const password = () => randomBytes(24).toString('base64url');
function find(markup, tag, accept) {
  const stack = [parse(markup)];
  while (stack.length) {
    const node = stack.pop();
    const attributes = Object.fromEntries((node.attrs ?? []).map(({name, value}) => [name, value]));
    if (node.tagName === tag && accept(attributes)) return [node, attributes];
    stack.push(...node.childNodes ?? []);
  }
}
function csrf(text, action) {
  const form = find(text, 'form', attrs => attrs.action === action)?.[0];
  return form?.childNodes.find(el => el.tagName === 'input' && el.attrs.some(x => x.name === 'name' && x.value === '_csrf'))?.attrs.find(x => x.name === 'value')?.value;
}
const mailLink = (html, path) => find(html, 'a', attrs => attrs.href?.startsWith(`${path}?token=`))?.[1].href;

function browser(base) {
  const cookies = new Map();
  const cookie = () => [...cookies].map(([key, value]) => `${key}=${value}`).join('; ');
  async function get(path, options = {}) {
    const response = await fetch(base + path, { redirect: 'manual', ...options, headers: { cookie: cookie(), ...options.headers } });
    for (const header of response.headers.getSetCookie()) {
      const [key, value] = header.split(';')[0].split('=');
      if (value) cookies.set(key, value); else cookies.delete(key);
    }
    return { response, status: response.status, location: response.headers.get('location'), body: await response.text() };
  }
  const post = (path, page, fields = {}, headers = {}) => get(path, { method: 'POST', headers: {
    'content-type': 'application/x-www-form-urlencoded', origin: base, ...headers },
  body: new URLSearchParams({ _csrf: csrf(page.body, path) ?? '', ...fields }) });
  return { get, post, cookie };
}

async function fixture(t, options) {
  const { createStarterApp } = await import('../../bootstrap/app.mjs');
  const app = createStarterApp(options);
  const base = await serve(t, app.handler());
  t.after(() => app.close());
  return { app, base, guest: browser(base) };
}

async function register(client, { email = 'example@example.test', name = 'Morgan', secret = password(), verify = true } = {}) {
  const page = await client.get('/register');
  assert.equal(page.status, 200);
  const created = await client.post('/register', page, { email, name, password: secret, confirmation: secret });
  assert.equal(created.location, '/verify-email', `register returned ${created.status}`);
  if (verify) {
    const mail = await client.get('/dev/mail');
    const link = mailLink(mail.body, '/verify-email');
    assert.ok(link, 'expected a local verification link');
    const verification = await client.get(link);
    assert.equal(verification.status, 200);
    const action = await client.post('/verify-email', verification, { token: new URL(link, 'http://test.local').searchParams.get('token') });
    assert.equal(action.location, '/dashboard');
  }
  return { email, name, secret };
}

async function signIn(client, email, secret) {
  return client.post('/login', await client.get('/login'), { email, password: secret });
}

test('starter home replaces the sample app, and password routes guard private pages', async t => {
  const { guest } = await fixture(t);
  const home = await guest.get('/');
  assert.equal(home.status, 200);
  assert.ok(/application boilerplate/i.test(home.body), 'The landing page should describe what the application is for');
  assert.ok(!/Work board|Transfer lab/.test(home.body));
  assert.equal((await guest.get('/transfers')).status, 404);
  assert.equal((await guest.get('/dashboard')).location, '/login');
  assert.equal((await guest.get('/settings/profile')).location, '/login');
  assert.equal((await guest.get('/settings/password')).location, '/login');
});

test('sign-up starts a session, requires email verification, and logging out closes it', async t => {
  const { guest } = await fixture(t);
  const created = await register(guest, { verify: false });
  assert.equal((await guest.get('/dashboard')).location, '/verify-email');
  const link = mailLink((await guest.get('/dev/mail')).body, '/verify-email');
  const confirm = await guest.get(link);
  assert.equal((await guest.get('/dashboard')).location, '/verify-email', 'GET does not change verification status');
  const token = new URL(link, 'http://test.local').searchParams.get('token');
  assert.equal((await guest.post('/verify-email', confirm, { token })).location, '/dashboard');
  const page = await guest.get('/dashboard');
  assert.equal(page.status, 200);
  assert.match(page.body, /Dashboard/);
  assert.ok(!page.body.includes(created.secret));
  assert.equal((await guest.post('/logout', page)).location, '/login');
  assert.equal((await guest.get('/dashboard')).location, '/login');
});

test('sign-in errors are generic and native mutations require CSRF and same origin', async t => {
  const { guest, base } = await fixture(t);
  const created = await register(guest);
  const other = browser(base);
  const page = await other.get('/login');
  assert.equal((await other.post('/login', page, { email: created.email, password: created.secret, _csrf: '' })).status, 403);
  assert.equal((await other.post('/login', page, { email: created.email, password: created.secret }, { origin: 'https://example.invalid' })).status, 403);
  const wrong = await signIn(other, created.email, password());
  const missing = await signIn(other, 'missing@example.test', password());
  assert.equal(wrong.status, 422);
  assert.equal(missing.status, 422);
  assert.match(wrong.body, /Email or password was incorrect/);
  assert.match(missing.body, /Email or password was incorrect/);
  assert.equal((await signIn(other, created.email, created.secret)).location, '/dashboard');
});

test('recovery has a generic reply, keeps preview mail browser-local, and invalidates old credentials', async t => {
  const { guest, base } = await fixture(t);
  const created = await register(guest);
  const recover = browser(base);
  const forgot = await recover.get('/forgot-password');
  const none = await recover.post('/forgot-password', forgot, { email: 'missing@example.test' });
  const yes = await recover.post('/forgot-password', forgot, { email: created.email });
  assert.equal(none.location, yes.location);
  assert.equal(yes.location, '/forgot-password?sent=1');
  assert.equal(mailLink((await guest.get('/dev/mail')).body, '/reset-password'), undefined);
  const link = mailLink((await recover.get('/dev/mail')).body, '/reset-password');
  assert.ok(link);
  const fields = { token: new URL(link, 'http://test.local').searchParams.get('token'), password: password() };
  fields.confirmation = fields.password;
  const reset = await recover.get(link);
  assert.equal(reset.status, 200);
  assert.equal((await recover.post('/reset-password', reset, fields)).location, '/login?reset=1');
  assert.equal((await recover.post('/reset-password', reset, fields)).status, 422);
  assert.equal((await guest.get('/dashboard')).location, '/login');
  assert.equal((await signIn(recover, created.email, created.secret)).status, 422);
  assert.equal((await signIn(recover, created.email, fields.password)).location, '/dashboard');
});

test('profile saves in SQLite and old Livewire snapshots fail after the account session changes', async t => {
  const { guest } = await fixture(t);
  const created = await register(guest);
  const page = await guest.get('/settings/profile');
  assert.equal(page.status, 200);
  const token = attr(page.body, 'wire:snapshot');
  const send = () => guest.get('/_wire/update', { method: 'POST', headers: {
    'content-type': 'application/json', 'x-wire-csrf': attr(page.body, 'wire:csrf') },
  body: JSON.stringify({ components: [{ snapshot: token, updates: [['name', 'Morgan Updated'], ['theme', 'dark']], calls: [{ method: 'save' }] }] }) });
  const update = await send();
  assert.equal(update.status, 200);
  const state = payload(JSON.parse(update.body).components[0].snapshot).state;
  assert.equal(state.name, 'Morgan Updated');
  assert.equal(state.theme, 'dark');
  assert.ok(!JSON.stringify(state).includes(created.secret));
  const fresh = await guest.get('/settings/profile');
  assert.match(fresh.body, /Morgan Updated/);
  assert.match(fresh.body, /data-theme="dark"/);
  assert.equal((await guest.post('/logout', fresh)).location, '/login');
  assert.equal((await signIn(guest, created.email, created.secret)).location, '/dashboard');
  assert.equal((await send()).status, 403);
});

test('password change requires the current password, rotates the session, and revokes other browsers', async t => {
  const { guest, base } = await fixture(t);
  const created = await register(guest);
  const other = browser(base);
  await signIn(other, created.email, created.secret);
  const page = await guest.get('/settings/password');
  const next = password();
  const fields = { current: created.secret, password: next, confirmation: next };
  assert.equal((await guest.post('/settings/password', page, { ...fields, current: password() })).status, 422);
  assert.equal((await guest.post('/settings/password', page, fields)).location, '/settings/password?updated=1');
  assert.equal((await guest.get('/dashboard')).status, 200);
  assert.equal((await other.get('/dashboard')).location, '/login');
  assert.equal((await signIn(other, created.email, created.secret)).status, 422);
  assert.equal((await signIn(other, created.email, next)).location, '/dashboard');
});

test('production rejects insecure startup and does not serve the development inbox', async t => {
  const { createStarterApp } = await import('../../bootstrap/app.mjs');
  assert.throws(() => createStarterApp({ production: true, preview: true }), /production|HTTPS/i);
  const { guest } = await fixture(t, { production: true, origin: 'https://starter.example.test', secret: randomBytes(32), deliver: async () => {} });
  assert.equal((await guest.get('/dev/mail')).status, 404);
  const { response } = await guest.get('/login');
  assert.match(response.headers.get('set-cookie'), /__Host-.*Secure/);
});

test('email changes recheck credentials, revoke other sessions, and require a new verification', async t => {
  const { guest, base } = await fixture(t);
  const account = await register(guest);
  const other = browser(base);
  await signIn(other, account.email, account.secret);
  const page = await guest.get('/settings/email');
  const next = 'updated@example.test';
  assert.equal((await guest.post('/settings/email', page, { email: next, current: password() })).status, 422);
  assert.equal((await guest.post('/settings/email', page, { email: next, current: account.secret })).location, '/verify-email');
  assert.equal((await guest.get('/dashboard')).location, '/verify-email');
  assert.equal((await other.get('/dashboard')).location, '/login');
  const preview = await guest.get('/dev/mail');
  assert.match(preview.body, /updated@example\.test/);
  assert.equal(find(preview.body, 'li', () => true)?.[0].parentNode.childNodes.filter(node => node.tagName === 'li').length, 1);
  const link = mailLink(preview.body, '/verify-email');
  const token = new URL(link, base).searchParams.get('token');
  assert.equal((await guest.post('/verify-email', await guest.get(link), { token })).location, '/dashboard');
  assert.match((await guest.get('/dashboard')).body, /Verified email/);
});

test('account deletion requires confirmation and the current password, then removes credentials and sessions', async t => {
  const { guest, base } = await fixture(t);
  const account = await register(guest);
  const other = browser(base);
  await signIn(other, account.email, account.secret);
  const page = await guest.get('/settings/password');
  const action = '/settings/account/delete';
  assert.equal((await guest.post(action, page, { current: account.secret })).status, 422);
  assert.equal((await guest.post(action, page, { current: password(), confirm: 'yes' })).status, 422);
  assert.equal((await guest.post(action, page, { current: account.secret, confirm: 'yes' })).location, '/login?deleted=1');
  assert.equal((await guest.get('/dashboard')).location, '/login');
  assert.equal((await other.get('/dashboard')).location, '/login');
  assert.equal((await signIn(guest, account.email, account.secret)).status, 422);
});

test('the sign-in attempt limit is actually enforced before password verification', async t => {
  const { guest } = await fixture(t);
  const page = await guest.get('/login');
  const input = { email: 'no-account@example.test', password: password() };
  for (let attempt = 0; attempt < 5; attempt++) assert.equal((await guest.post('/login', page, input)).status, 422);
  const denied = await guest.post('/login', page, input);
  assert.equal(denied.status, 429);
  assert.ok(Number(denied.response.headers.get('retry-after')) > 0);
});

test('admin access uses the current account role on both page loads and component updates', async t => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const scratch = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'hermes', 'cache', 'scratch') : tmpdir();
  const directory = await mkdtemp(join(scratch, 'wire-admin-route-'));
  const database = join(directory, 'starter.sqlite');
  const { createStarterApp } = await import('../../bootstrap/app.mjs');
  const app = createStarterApp({ database });
  const base = await serve(t, app.handler());
  t.after(async () => { app.close(); await rm(directory, { recursive: true, force: true }); });
  const guest = browser(base);
  assert.equal((await guest.get('/admin')).location, '/login');
  assert.equal((await guest.get('/admin/users')).location, '/login');
  const member = await register(guest);
  for (const path of ['/admin', '/admin/users', '/admin/users/invite', '/admin/users/unknown', '/admin/sessions', '/admin/activity', '/admin/settings', '/admin/system']) {
    assert.equal((await guest.get(path)).status, 403, path);
  }
  assert.doesNotMatch((await guest.get('/dashboard')).body, /href="\/admin"/);
  const { grantAdmin } = await import('../../app/Console/Commands/GrantAdmin.mjs');
  grantAdmin(member.email, { filename: database });
  assert.match((await guest.get('/dashboard')).body, /href="\/admin"/);
  const page = await guest.get('/admin');
  assert.equal(page.status, 200);
  assert.match(page.body, /<h1>Administration<\/h1>/);
  const update = () => guest.get('/_wire/update', { method: 'POST', headers: {
    'content-type': 'application/json', 'x-wire-csrf': attr(page.body, 'wire:csrf') },
    body: JSON.stringify({ components: [{ snapshot: attr(page.body, 'wire:snapshot'), calls: [{ method: '$refresh' }] }] }) });
  assert.match(JSON.parse((await update()).body).components[0].html, /Registered accounts/);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(database);
  try { db.prepare("UPDATE users SET role = 'member' WHERE email = ?").run(member.email); }
  finally { db.close(); }
  assert.equal(JSON.parse((await update()).body).components[0].error.status, 403);
});
