import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAccounts } from '../../app/Models/AccountStore.mjs';
import { databasePaths } from '../../config/database.mjs';
import { signingPaths } from '../../config/app.mjs';

async function disposableRoot(t) {
  const scratch = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'hermes', 'cache', 'scratch') : tmpdir();
  const folder = await mkdtemp(join(scratch, 'wire-project-layout-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 4 }));
  return folder;
}

test('new application data uses Laravel-style locations and explicit database overrides still work', async t => {
  const root = await disposableRoot(t);
  const { canonical, filename } = databasePaths({ root, env: {} });
  assert.equal(filename, canonical);
  assert.equal(filename, join(root, 'database', 'database.sqlite'));
  assert.equal(signingPaths({ root }).filename, join(root, 'storage', 'framework', '.wire-secret'));
  assert.equal(databasePaths({ root, env: { WIRE_DATABASE: 'custom.sqlite' } }).filename, join(root, 'custom.sqlite'));
});

test('relocation copies legacy accounts and active sessions without rotating the signing key or deleting the source', async t => {
  const root = await disposableRoot(t);
  await mkdir(join(root, 'data'));
  const legacy = databasePaths({ root, env: {} }).legacy;
  const privateKey = randomBytes(32);
  const key = signingPaths({ root });
  await writeFile(key.legacy, privateKey);
  const store = openAccounts({ filename: legacy });
  let account, session;
  try {
    account = store.register({ name: 'Legacy Admin', email: 'legacy@example.test', hash: 'test-not-a-password' });
    store.verifyEmail(store.issueToken(account.id, 'verify'), account.id);
    store.grantAdmin(account.id, account.email);
    session = store.startSession(account.id);
  } finally { store.close(); }
  assert.equal(databasePaths({ root, env: {} }).filename, legacy);
  const { relocateLegacyData } = await import('../../app/Console/Commands/RelocateLegacyData.mjs');
  const result = await relocateLegacyData({ root, env: {} });
  assert.equal(databasePaths({ root, env: {} }).filename, result.database);
  assert.ok((await readFile(result.signingKey)).equals(privateKey));
  const checking = openAccounts({ filename: result.database });
  try { assert.equal(checking.session(session.token).user.role, 'admin'); }
  finally { checking.close(); }
  await assert.rejects(relocateLegacyData({ root, env: {} }), /already exists/);
  const original = openAccounts({ filename: legacy });
  try { assert.equal(original.byEmail(account.email).id, account.id); }
  finally { original.close(); }
});
