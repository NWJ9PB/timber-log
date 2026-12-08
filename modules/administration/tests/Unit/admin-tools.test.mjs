import assert from 'node:assert/strict';
import test from 'node:test';
import { openAccounts } from '../../../../app/Models/AccountStore.mjs';

function fixture(t) {
  let time = 1700000000000;
  const store = openAccounts({ now: () => time, sessionTtl: 1000 });
  t.after(() => store.close());
  const add = (name, email) => {
    const user = store.register({ name, email, hash: 'test-inactive' });
    store.verifyEmail(store.issueToken(user.id, 'verify'), user.id);
    return user;
  };
  const owner = add('Owner', 'owner@example.test'), member = add('Member', 'member@example.test');
  store.grantAdmin(owner.id, owner.email);
  const ownerSession = store.startSession(owner.id, { remember: true });
  const memberSession = store.startSession(member.id);
  const admin = store.admin.forSession(store.session(ownerSession.token).id);
  return { store, owner, member, ownerSession, memberSession, admin, advance: amount => { time += amount; } };
}

test('session inventory exposes safe references and can revoke a selected session but not the operator session', t => {
  const { store, admin, ownerSession, memberSession, member } = fixture(t);
  const memberRecord = admin.sessions({ search: 'member@example.test' });
  assert.equal(memberRecord.total, 1);
  const [row] = memberRecord.rows;
  assert.match(row.ref, /^[a-f0-9]{32}$/);
  assert.equal(row.userId, member.id);
  assert.ok(!JSON.stringify(row).includes(store.session(memberSession.token).id));
  assert.ok(!JSON.stringify(row).includes(memberSession.token));
  const current = admin.sessions({}).rows.find(session => session.current);
  assert.throws(() => admin.revokeSession(current.ref), error => error.status === 422);
  admin.revokeSession(row.ref);
  assert.equal(store.session(memberSession.token), null);
  assert.ok(store.session(ownerSession.token));
  assert.throws(() => admin.revokeSession(row.ref), error => error.status === 404);
  assert.equal(admin.activity({ action: 'session.revoked' }).total, 1);
});

test('audited workspace settings close public registration without blocking invitations', t => {
  const { store, admin, memberSession } = fixture(t);
  assert.equal(admin.settings().registrationOpen, true);
  assert.throws(() => store.admin.forSession(store.session(memberSession.token).id).saveSettings({ name: 'Wrong', registrationOpen: false }), error => error.status === 403);
  const settings = admin.saveSettings({ name: ' Acme workspace ', registrationOpen: false });
  assert.deepEqual(settings, { name: 'Acme workspace', registrationOpen: false });
  assert.deepEqual(store.admin.settings(), settings);
  assert.throws(() => store.register({ name: 'Late', email: 'late@example.test', hash: 'test-inactive' }), error => error.status === 403);
  admin.invite({ name: 'Invited', email: 'allowed@example.test' });
  const event = admin.activity({ action: 'settings.updated' }).rows[0];
  assert.equal(event.actor, 'owner@example.test');
  assert.match(event.detail, /registration/i);
  assert.ok(admin.activity({ search: 'allowed@example.test' }).rows.some(row => row.action === 'user.invited'));
});

test('maintenance checks SQLite and prunes only expired credentials', t => {
  const { store, admin, member, ownerSession, memberSession, advance } = fixture(t);
  const expiring = store.issueToken(member.id, 'reset', 1000);
  const retained = store.issueToken(member.id, 'verify', 30_000);
  advance(1001);
  assert.deepEqual(admin.prune(), { sessions: 1, tokens: 1 });
  assert.equal(store.session(memberSession.token), null);
  assert.equal(store.tokenUser(expiring, 'reset'), null);
  assert.equal(store.tokenUser(retained, 'verify'), member.id);
  assert.ok(store.session(ownerSession.token));
  assert.equal(admin.system().expiredSessions, 0);
  assert.equal(admin.checkDatabase().ok, true);
  assert.equal(admin.activity({ action: 'system.pruned' }).total, 1);
});
