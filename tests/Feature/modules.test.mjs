import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createStarterApp } from '../../bootstrap/app.mjs';
import { openAccounts } from '../../app/Models/AccountStore.mjs';
import { createModuleRegistry } from '../../app/Services/ModuleRegistry.mjs';
import { authentication } from '../../modules/authentication/module.mjs';
import { workspace } from '../../modules/workspace/module.mjs';
import { administration } from '../../modules/administration/module.mjs';
import { Component, html } from '../../packages/wire-node/src/index.mjs';
import { send } from '../../packages/wire-node/src/protocol.mjs';
import { serve, attr } from '../Support/http.mjs';
import { freshDatabase } from '../Support/fresh-database.mjs';

function issue(store, user, admin) {
  const account = store.register({ name: user, email: `${user.toLowerCase()}@example.test`, hash: 'not-a-password' });
  store.verifyEmail(store.issueToken(account.id, 'verify'), account.id);
  if (admin) store.grantAdmin(account.id, account.email);
  return `wire_auth=${store.startSession(account.id).token}`;
}

class Notes extends Component {
  render() { return html`<section><h1>Team notes</h1><p>Installed workspace feature</p></section>`; }
}

const moduleRegistry = createModuleRegistry([authentication, ...workspace, ...administration, {
  id: 'notes', title: 'Team notes', area: 'workspace', defaultEnabled: false, dependsOn: ['dashboard'],
  optionalDependsOn: ['notes-directory'],
  pages: [{ path: '/notes', name: 'notes', component: Notes, title: 'Team notes', access: 'verified' }],
  native: [{ path: '/notes/status', methods: ['GET'], access: 'verified', handle: ctx => send(ctx.res, 200, { available: true }) }],
  navigation: [{ path: '/notes', label: 'Notes' }],
}]);

test('module management persists between app instances and reauthorizes saved component snapshots', async t => {
  const { filename, cleanup } = await freshDatabase();
  const store = openAccounts({ filename });
  let admin, regular;
  try { admin = issue(store, 'Operator', true); regular = issue(store, 'Member', false); }
  finally { store.close(); }
  const settings = { database: filename, secret: randomBytes(32), moduleRegistry };
  const a = createStarterApp(settings), b = createStarterApp(settings);
  const first = await serve(t, a.handler()), second = await serve(t, b.handler());
  t.after(async () => { a.close(); b.close(); await cleanup(); });
  const get = (base, path, cookie = admin) => fetch(base + path, { headers: { cookie }, redirect: 'manual' });
  assert.equal((await get(second, '/admin/modules', regular)).status, 403);
  const manager = await get(first, '/admin/modules');
  assert.equal(manager.status, 200);
  const markup = await manager.text();
  assert.ok(markup.includes('data-module-id="sessions"'));
  assert.ok(markup.includes('data-module-package="notes"'));
  assert.ok(markup.includes('Optional:') && markup.includes('notes-directory (Not installed)'));
  const cookies = [admin, ...manager.headers.getSetCookie().map(value => value.split(';')[0])].join('; ');
  const page = await get(second, '/admin/sessions', cookies);
  assert.equal(page.status, 200);
  const oldSessions = await page.text();
  const commit = async (base, source, action, args = []) => {
    const response = await fetch(base + '/_wire/update', { method: 'POST', headers: { cookie: cookies,
      'content-type': 'application/json', 'x-wire-csrf': attr(source, 'wire:csrf') },
      body: JSON.stringify({ components: [{ snapshot: attr(source, 'wire:snapshot'), calls: [{ method: action, args }] }] }) });
    assert.equal(response.status, 200);
    return (await response.json()).components[0];
  };
  const toggle = (id, enable) => commit(first, markup, 'setEnabled', [id, enable]);
  assert.ok((await toggle('users', false)).html.includes('Sessions'));
  assert.equal((await toggle('module-manager', false)).effects?.redirect, undefined);
  assert.equal((await get(second, '/admin/users', cookies)).status, 200);
  assert.ok((await toggle('sessions', false)).effects?.redirect);
  assert.equal((await get(second, '/admin/sessions', cookies)).status, 404);
  assert.equal((await commit(second, oldSessions, '$refresh')).error?.status, 404);
  assert.ok((await toggle('users', false)).effects?.redirect);
  assert.equal((await get(second, '/admin/users/invite', cookies)).status, 404);
  const blocked = await toggle('sessions', true);
  assert.ok(blocked.html.includes('Enable Users before enabling Sessions.') && blocked.effects?.redirect === undefined);
  const raw = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.deepEqual(raw.prepare('SELECT id, enabled FROM app_modules ORDER BY id').all().map(row => [row.id, row.enabled]),
      [['sessions', 0], ['users', 0]]);
  } finally { raw.close(); }
  const overview = await (await get(second, '/admin', cookies)).text();
  assert.ok(!overview.includes('href="/admin/sessions"') && !overview.includes('href="/admin/users/invite"'));
  assert.ok(overview.includes('href="/admin/modules"'));
  const regularView = await (await get(first, '/dashboard', regular)).text();
  assert.ok(regularView.includes('Workspace navigation') && !regularView.includes('href="/admin/modules"'));
  assert.ok((await toggle('users', true)).effects?.redirect);
  assert.ok((await toggle('sessions', true)).effects?.redirect);
  assert.equal((await get(second, '/admin/sessions', cookies)).status, 200);
  const audit = await (await get(second, '/admin/activity', cookies)).text();
  assert.ok(audit.includes('Module disabled') && audit.includes('Module enabled'));
  assert.equal((await get(second, '/notes', regular)).status, 404);
  assert.equal((await get(second, '/notes/status', regular)).status, 404);
  assert.ok((await toggle('notes', true)).effects?.redirect);
  const notes = await get(second, '/notes', regular);
  assert.equal(notes.status, 200);
  const notesMarkup = await notes.text();
  assert.ok(notesMarkup.includes('Installed workspace feature') && notesMarkup.includes('href="/notes"'));
  assert.deepEqual(await (await get(second, '/notes/status', regular)).json(), { available: true });
  assert.ok((await toggle('notes', false)).effects?.redirect);
  assert.equal((await get(second, '/notes/status', regular)).status, 404);
});
