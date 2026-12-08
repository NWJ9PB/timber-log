import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { openAccounts } from '../../../../app/Models/AccountStore.mjs';
import { createAuth } from '../../../../app/Services/AccountAuth.mjs';
import { hashPassword } from '../../../../app/Services/Credentials.mjs';
import { freshDatabase } from '../../../../tests/Support/fresh-database.mjs';

const password = () => randomBytes(24).toString('base64url');
async function fixture(t) {
  let now = 1700000000000;
  const { filename, cleanup } = await freshDatabase();
  const clock = () => now;
  const store = openAccounts({ filename, now: clock });
  const auth = createAuth({ database: filename, clock });
  t.after(async () => { auth.close(); store.close(); await cleanup(); });
  const key = password(), hash = await hashPassword(key);
  const add = (name, email, verified = true) => {
    const user = store.register({ name, email, hash });
    if (verified) store.verifyEmail(store.issueToken(user.id, 'verify'), user.id);
    return user;
  };
  const owner = add('Owner', 'owner@example.test');
  const member = add('Regular Member', 'member@example.test');
  store.grantAdmin(owner.id, owner.email);
  const ownerLogin = store.startSession(owner.id);
  const memberLogin = store.startSession(member.id);
  return { auth, store, owner, member, ownerLogin, memberLogin, add, key, advance: ms => { now += ms; } };
}
const rejected = status => error => error.status === status;

test('user administration is restricted to active verified administrators, and search is literal and paginated', async t => {
  const v = await fixture(t);
  const { auth, ownerLogin, memberLogin } = v;
  assert.throws(() => auth.admin(memberLogin.token).users({}), rejected(403));
  assert.throws(() => auth.admin('invalid').users({}), rejected(403));
  v.add('Percent % marker', 'percent@example.test');
  for (let i = 0; i < 23; i++) v.add(`Account ${i}`, `page-${i}@example.test`);
  const admin = auth.admin(ownerLogin.token);
  const matches = admin.users({ search: '%', sort: 'name' });
  assert.deepEqual(matches.rows.map(row => row.email), ['percent@example.test']);
  const second = admin.users({ page: 2, sort: 'name' });
  assert.equal(second.total, 26);
  assert.equal(second.page, 2);
  assert.equal(second.rows.length, 6);
  assert.ok(second.rows.every(row => !Object.hasOwn(row, 'hash')));
  v.store.logout(ownerLogin.token);
  assert.throws(() => admin.users({}), rejected(403));
});

test('an administrator can invite a member without a password, and accepting the link activates it once', async t => {
  const { auth, ownerLogin } = await fixture(t);
  const admin = auth.admin(ownerLogin.token);
  const { user, link } = admin.invite({ name: 'New Member', email: 'invite@example.test' });
  assert.equal(user.invited, true);
  assert.equal(user.role, 'member');
  assert.equal(auth.tokenAvailable(link.token, 'reset'), true);
  assert.equal(auth.isInvitation(link.token), true);
  assert.throws(() => admin.setRole(user.id, 'admin'), rejected(422));
  assert.throws(() => admin.invite({ name: 'Duplicate', email: 'invite@example.test' }), rejected(422));
  const next = password();
  assert.equal(await auth.resetPassword(link.token, next), true);
  assert.equal(auth.tokenAvailable(link.token, 'reset'), false);
  const login = await auth.authenticate('invite@example.test', next);
  assert.ok(login.user.emailVerifiedAt);
  assert.equal(admin.user(user.id).invited, false);
});

test('editing an email invalidates credentials from old sessions and requires re-verification', async t => {
  const { auth, ownerLogin, member, memberLogin } = await fixture(t);
  const admin = auth.admin(ownerLogin.token);
  const oldLink = auth.createPasswordReset(member.email);
  const updated = admin.updateUser(member.id, { name: 'Renamed', email: 'renamed@example.test' });
  assert.equal(updated.name, 'Renamed');
  assert.equal(updated.emailVerifiedAt, null);
  assert.equal(auth.session(memberLogin.token), null);
  assert.equal(auth.tokenAvailable(oldLink.token, 'reset'), false);
});

test('suspension and archiving revoke access and distinguish restoration from reactivation', async t => {
  const { auth, owner, ownerLogin, member, memberLogin, key } = await fixture(t);
  const admin = auth.admin(ownerLogin.token);
  assert.throws(() => admin.setStatus(owner.id, 'suspended'), rejected(422));
  assert.throws(() => admin.setRole(owner.id, 'member'), rejected(422));
  admin.setStatus(member.id, 'suspended');
  assert.equal(auth.session(memberLogin.token), null);
  assert.equal(await auth.authenticate(member.email, key), null);
  assert.equal(auth.createPasswordReset(member.email), null);
  admin.setStatus(member.id, 'archived');
  assert.throws(() => admin.setStatus(member.id, 'active'), rejected(422));
  assert.equal(admin.setStatus(member.id, 'suspended').status, 'suspended');
  assert.equal(await auth.authenticate(member.email, key), null);
  assert.equal(admin.setStatus(member.id, 'active').status, 'active');
  assert.ok(await auth.authenticate(member.email, key));
});

test('role changes require a verified target and cannot downgrade the actor or strand the last admin', async t => {
  const { auth, owner, ownerLogin, member, memberLogin, key, add } = await fixture(t);
  const admin = auth.admin(ownerLogin.token);
  const unverified = add('Unverified', 'unverified@example.test', false);
  assert.throws(() => admin.setRole(unverified.id, 'admin'), rejected(422));
  await assert.rejects(auth.deleteAccount(ownerLogin.token, key), /another verified administrator/i);
  await assert.rejects(auth.changeEmail(owner.id, 'different@example.test', key, ownerLogin.token), /another verified administrator/i);
  assert.equal(admin.setRole(member.id, 'admin').role, 'admin');
  assert.equal(auth.session(memberLogin.token), null);
  const login = await auth.authenticate(member.email, key);
  assert.equal(auth.session(login.token).user.role, 'admin');
  assert.throws(() => admin.setStatus(member.id, 'suspended'), rejected(422));
  assert.equal(admin.setRole(member.id, 'member').role, 'member');
  assert.equal(auth.session(login.token), null);
});
