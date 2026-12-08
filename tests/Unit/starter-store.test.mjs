import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const password = () => randomBytes(24).toString('base64url');
async function fixture(t, options) {
  const { openAccounts } = await import('../../app/Models/AccountStore.mjs');
  const { hashPassword } = await import('../../app/Services/Credentials.mjs');
  const db = openAccounts(options);
  t.after(() => db.close());
  const hash = await hashPassword(password());
  const user = db.register({ name: 'User', email: 'example@example.test', hash });
  return { db, user, hash };
}

test('passwords have independently salted hashes and are verified without storing plaintext', async () => {
  const { hashPassword, checkPassword } = await import('../../app/Services/Credentials.mjs');
  const key = password();
  const first = await hashPassword(key), second = await hashPassword(key);
  assert.notEqual(first, second);
  assert.ok(!first.includes(key));
  assert.equal(await checkPassword(key, first), true);
  assert.equal(await checkPassword(password(), first), false);
  assert.equal(await checkPassword(key, 'invalid'), false);
});

test('account, normalized identity, and hashed sessions persist across SQLite reopen', async t => {
  const scratch = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'hermes', 'cache', 'scratch') : tmpdir();
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(join(scratch, 'wire-starter-'));
  const file = join(dir, 'auth.sqlite');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { db, user, hash } = await fixture(t, { filename: file });
  assert.equal(db.register({ name: 'Duplicate', email: 'EXAMPLE@example.test', hash }), null);
  const session = db.startSession(user.id, { expectedHash: hash });
  assert.ok(session.token);
  assert.equal(db.session(session.token).user.id, user.id);
  assert.equal(db.session(session.token).id === session.token, false);
  assert.equal(db.session(session.token).user.hash, undefined);
  db.close();
  const { openAccounts } = await import('../../app/Models/AccountStore.mjs');
  const reopened = openAccounts({ filename: file });
  try {
    assert.equal(reopened.session(session.token).user.email, 'example@example.test');
    assert.equal(reopened.byEmail('EXAMPLE@example.test').id, user.id);
  } finally { reopened.close(); }
});

test('verification tokens are account-bound, time-limited and single-use', async t => {
  let now = 50_000;
  const { db, user } = await fixture(t, { now: () => now });
  const expired = db.issueToken(user.id, 'verify', 10);
  now += 11;
  assert.equal(db.verifyEmail(expired, user.id), false);
  const link = db.issueToken(user.id, 'verify', 5_000);
  assert.equal(db.verifyEmail(link, 'other'), false);
  assert.equal(db.verifyEmail(link, user.id), true);
  assert.equal(db.verifyEmail(link, user.id), false);
  assert.equal(db.byId(user.id).verifiedAt, now);
});

test('reset consumes the token and revokes every old session and reset link atomically', async t => {
  const { db, user, hash } = await fixture(t);
  const { hashPassword } = await import('../../app/Services/Credentials.mjs');
  const next = await hashPassword(password());
  const first = db.startSession(user.id, { expectedHash: hash }), second = db.startSession(user.id);
  const reset = db.issueToken(user.id, 'reset', 5_000), stillOutstanding = db.issueToken(user.id, 'reset', 5_000);
  assert.equal(db.resetPassword(reset, next), true);
  assert.equal(db.resetPassword(stillOutstanding, hash), false);
  assert.equal(db.session(first.token), null);
  assert.equal(db.session(second.token), null);
  assert.equal(db.startSession(user.id, { expectedHash: hash }), null);
  assert.ok(db.startSession(user.id, { expectedHash: next }).token);
});

test('session expiry and revoke-others leave the current session intact until it expires', async t => {
  let now = 1_000;
  const { db, user } = await fixture(t, { now: () => now });
  const first = db.startSession(user.id, { remember: false });
  const second = db.startSession(user.id, { remember: true });
  assert.equal(db.listSessions(user.id).length, 2);
  db.revokeOthers(user.id, db.session(first.token).id);
  assert.ok(db.session(first.token));
  assert.equal(db.session(second.token), null);
  now += first.maxAge * 1000;
  assert.equal(db.session(first.token), null);
});
