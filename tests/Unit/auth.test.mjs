import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const password = () => randomBytes(18).toString('base64url');
const invalid = (field, message) => error => error.fields?.[field] === message;

async function fixture(t, options = {}) {
  const { createAuth } = await import('../../app/Services/AccountAuth.mjs');
  const auth = createAuth(options);
  t.after(() => auth.close());
  return auth;
}

test('accounts and hashed sessions survive a database reopen without storing plaintext credentials', async t => {
  const parent = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'hermes', 'cache', 'scratch') : tmpdir();
  const directory = await mkdtemp(join(parent, 'wire-auth-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, 'auth.sqlite');
  const { createAuth } = await import('../../app/Services/AccountAuth.mjs');
  const first = createAuth({ database });
  const pass = password();
  let user, login;
  try {
    user = await first.register({ name: ' Ada ', email: 'Ada@Example.TEST ', password: pass });
    assert.equal(user.name, 'Ada');
    assert.equal(user.email, 'ada@example.test');
    assert.equal(user.emailVerifiedAt, null);
    assert.ok(!JSON.stringify(user).includes(pass) && !Object.hasOwn(user, 'password_hash'));
    login = await first.authenticate('ada@example.test', pass, { remember: true });
    await assert.rejects(first.register({ name: 'Another', email: user.email, password: pass }), error => !!error.fields?.email);
  } finally { first.close(); }
  const second = createAuth({ database });
  const conn = new DatabaseSync(database);
  try {
    assert.equal(second.session(login.token).user.id, user.id);
    assert.equal(login.remember, true);
    const row = conn.prepare('SELECT hash FROM users WHERE id = ?').get(user.id);
    const session = conn.prepare('SELECT id FROM sessions WHERE user_id = ?').get(user.id);
    assert.match(row.hash, /^scrypt-v1\./);
    assert.notEqual(row.hash, pass);
    assert.notEqual(session.id, login.token);
    assert.equal(await second.authenticate(user.email, password()), null);
  } finally { conn.close(); second.close(); }
});

test('reset tokens expire, are single-use and revoke every existing session', async t => {
  let now = 1000;
  const auth = await fixture(t, { clock: () => now, resetTtl: 1000 });
  const first = password(), next = password();
  const user = await auth.register({ name: 'Sofia', email: 'sofia@example.test', password: first });
  const session = await auth.authenticate(user.email, first);
  assert.equal(auth.createPasswordReset('unknown@example.test'), null);
  const expired = auth.createPasswordReset(user.email);
  now += 1001;
  assert.equal(await auth.resetPassword(expired.token, next), false);
  const outstanding = auth.createPasswordReset(user.email);
  const reset = auth.createPasswordReset(user.email);
  assert.equal(await auth.resetPassword(reset.token, next), true);
  assert.equal(await auth.resetPassword(outstanding.token, first), false);
  assert.equal(await auth.resetPassword(reset.token, first), false);
  assert.equal(auth.session(session.token), null);
  assert.equal(await auth.authenticate(user.email, first), null);
  assert.equal((await auth.authenticate(user.email, next))?.user.id, user.id);
});

test('email changes require the current password and invalidate prior verification links', async t => {
  const auth = await fixture(t);
  const pass = password();
  const user = await auth.register({ name: 'Mei', email: 'mei@example.test', password: pass });
  const first = auth.createVerification(user.id);
  assert.equal(auth.verifyEmail(first.token).id, user.id);
  assert.equal(auth.verifyEmail(first.token), null);
  await assert.rejects(auth.changeEmail(user.id, 'mei-new@example.test', password()), invalid('currentPassword', 'The current password is incorrect.'));
  const changed = await auth.changeEmail(user.id, 'mei-new@example.test', pass);
  assert.equal(changed.email, 'mei-new@example.test');
  assert.equal(changed.emailVerifiedAt, null);
  const next = auth.createVerification(user.id);
  assert.ok(auth.verifyEmail(next.token).emailVerifiedAt);
});

test('changing a password rotates the active session and revokes other sessions', async t => {
  const auth = await fixture(t);
  const first = password(), next = password();
  const user = await auth.register({ name: 'Nora', email: 'nora@example.test', password: first });
  const current = await auth.authenticate(user.email, first);
  const second = await auth.authenticate(user.email, first);
  assert.equal(auth.countSessions(user.id), 2);
  const rotated = await auth.changePassword(current.token, first, next);
  assert.equal(auth.session(current.token), null);
  assert.equal(auth.session(second.token), null);
  assert.equal(auth.session(rotated.token)?.user.id, user.id);
  assert.equal(auth.countSessions(user.id), 1);
  auth.endSession(rotated.token);
  assert.equal(auth.session(rotated.token), null);
});
