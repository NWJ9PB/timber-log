import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openAccounts } from '../../app/Models/AccountStore.mjs';
import { freshDatabase } from '../Support/fresh-database.mjs';

async function fixture(t) {
  const { filename, cleanup } = await freshDatabase();
  openAccounts({ filename }).close();
  const { createSharedRuntime } = await import('../../app/Services/SharedRuntime.mjs');
  let now = 1000;
  const config = { database: filename, secret: randomBytes(32), clock: () => now };
  const left = createSharedRuntime(config), right = createSharedRuntime(config);
  t.after(async () => { left.close(); right.close(); await cleanup(); });
  return { left, right, filename, advance: time => { now += time; } };
}

test('separate SQLite connections share component sessions and atomically consume downloads', async t => {
  const { left, right, advance } = await fixture(t);
  left.sessionStore.set('scope', 'display', { theme: 'dark' });
  assert.deepEqual(right.sessionStore.get('scope', 'display'), { theme: 'dark' });
  assert.equal(right.sessionStore.get('other', 'display'), undefined);
  const id = left.fileStore.put({ kind: 'download', sid: 'owner', identity: null, name: 'report.txt', bytes: Buffer.from('test output') });
  assert.equal(right.fileStore.take(id, entry => entry.sid === 'other'), undefined);
  assert.equal(right.fileStore.take(id, entry => entry.sid === 'owner').bytes.toString(), 'test output');
  assert.equal(left.fileStore.get(id), undefined);
  advance(24 * 60 * 60_000 + 1);
  assert.equal(left.sessionStore.get('scope', 'display'), undefined);
});

test('workers share enforced rate limits and browser-scoped preview mail is encrypted at rest', async t => {
  const { left, right, filename, advance } = await fixture(t);
  const headers = {};
  const response = { setHeader: (name, value) => { headers[name] = value; } };
  left.rate.consume({}, response, [['login.ip', 2]]);
  right.rate.consume({}, response, [['login.ip', 2]]);
  assert.throws(() => left.rate.consume({}, response, [['login.ip', 2]]), error => error.status === 429);
  assert.equal(headers['Retry-After'], '900');
  right.rate.clear('login.ip');
  left.rate.consume({}, response, [['login.ip', 2]]);
  const marker = randomBytes(20).toString('hex');
  const message = { kind: 'reset', url: 'http://localhost/reset-password?token=' + marker, expiresAt: 2000 };
  left.inbox.add('first-browser', message);
  assert.deepEqual(right.inbox.list('first-browser'), [message]);
  assert.deepEqual(right.inbox.list('another-browser'), []);
  const inspect = new DatabaseSync(filename, { readOnly: true });
  try {
    const raw = inspect.prepare('SELECT * FROM wire_preview_mail').all();
    assert.ok(!JSON.stringify(raw).includes(marker));
    assert.ok(!JSON.stringify(raw).includes('first-browser'));
  } finally { inspect.close(); }
  advance(1000);
  assert.deepEqual(right.inbox.list('first-browser'), []);
});
