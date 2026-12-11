import assert from 'node:assert/strict';
import test from 'node:test';
import { parse } from 'parse5';
import { createStarterApp } from '../../bootstrap/app.mjs';
import { openAccounts } from '../../app/Models/AccountStore.mjs';
import { createMailer } from '../../modules/authentication/mail/AccountMail.mjs';
import { welcome } from '../../modules/public-site/views/PublicSiteViews.mjs';
import { freshDatabase } from '../Support/fresh-database.mjs';
import { serve } from '../Support/http.mjs';

function text(node) { return node.nodeName === '#text' ? node.value : (node.childNodes ?? []).map(text).join(''); }
function elements(root, tag) {
  return [...(root.tagName === tag ? [root] : []), ...(root.childNodes ?? []).flatMap(n => elements(n, tag))];
}

test('a landing page and account email without workspace settings use the boilerplate name', async () => {
  const document = parse(String(welcome({})));
  assert.equal(text(elements(document, 'h1')[0]), 'Baseplate');
  const sent = [];
  const mailer = createMailer({ deliver: mail => sent.push(mail) });
  await mailer.send('verify', { email: 'member@example.test', token: 'fixture' }, { origin: 'http://127.0.0.1' });
  assert.equal(sent[0].text.split('\n')[0], 'Baseplate');
});

test('the saved workspace name appears on landing and auth pages, and in outgoing account email', async t => {
  const { filename, cleanup } = await freshDatabase();
  const name = 'Operations & <People> · Hub';
  const accounts = openAccounts({ filename });
  const initialName = accounts.admin.settings().name;
  const email = 'brand@example.test';
  try {
    const admin = accounts.register({ name: 'Operator', email, hash: 'test-account' });
    accounts.verifyEmail(accounts.issueToken(admin.id, 'verify'), admin.id);
    accounts.grantAdmin(admin.id, admin.email);
    const session = accounts.session(accounts.startSession(admin.id).token);
    accounts.admin.forSession(session.id).saveSettings({ name, registrationOpen: true });
  } finally { accounts.close(); }
  const delivered = [];
  const app = createStarterApp({ database: filename, deliver: mail => delivered.push(mail) });
  const base = await serve(t, app.handler());
  t.after(async () => { app.close(); await cleanup(); });
  for (const path of ['/', '/login', '/register', '/forgot-password', '/reset-password']) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    const content = await response.text();
    const document = parse(content);
    assert.ok(text(elements(document, 'title')[0]).endsWith(` · ${name}`), path);
    assert.ok(text(elements(document, 'body')[0]).includes(name), path);
    assert.ok(!text(elements(document, 'body')[0]).includes(initialName), `Unexpected fixed branding on ${path}`);
    if (path === '/') assert.equal(text(elements(document, 'h1')[0]), name);
  }
  const forgot = await fetch(base + '/forgot-password');
  const cookie = forgot.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const csrf = (await forgot.text()).match(/name="_csrf" value="([^"\n]+)"/)?.[1];
  assert.ok(csrf && cookie);
  const reset = await fetch(base + '/forgot-password', { method: 'POST', redirect: 'manual', headers: {
    cookie, origin: base, 'content-type': 'application/x-www-form-urlencoded',
  }, body: new URLSearchParams({ _csrf: csrf, email }) });
  assert.equal(reset.status, 303);
  assert.equal(delivered.length, 1);
  assert.ok(delivered[0].text.startsWith(name + '\n\n'));
  assert.ok(!delivered[0].text.includes(initialName));
});
