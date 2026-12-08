import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { freshDatabase } from '../Support/fresh-database.mjs';
import { loadConfiguration, signingPaths } from '../../config/app.mjs';
import { installationPath } from '../../config/deployment.mjs';
import { createAuth } from '../../app/Services/AccountAuth.mjs';

const entry = resolve('routes/console.mjs');
const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !['WIRE_MODE','WIRE_SHARDS','WIRE_DATABASE','WIRE_SECRET','SMTP_URL','PUBLIC_ORIGIN','MAIL_FROM','PORT','NODE_ENV'].includes(name)));
function run(root, args, input = undefined) {
  return spawnSync(process.execPath, [entry, 'app:install', ...args], { cwd: root, env: environment, input, encoding: 'utf8', timeout: 15_000 });
}

test('the CLI installer provisions a real database and signing key, and mode changes preserve the administrator', async t => {
  const { filename, cleanup } = await freshDatabase();
  t.after(cleanup);
  const root = dirname(filename);
  const email = 'first-admin@example.test';
  const password = randomBytes(22).toString('base64url');
  const first = run(root, ['--mode','shard','--shards','2','--admin-email',email,'--admin-name','First Administrator','--password-stdin'], password + '\r\n');
  assert.equal(first.status, 0, first.stderr);
  assert.ok(!first.stdout.includes(password));
  const shard = await loadConfiguration({ root, env: {} });
  assert.equal(shard.mode, 'shard'); assert.equal(shard.shards, 2);
  const saved = JSON.parse(await readFile(installationPath(root), 'utf8'));
  assert.deepEqual(saved, { version: 1, mode: 'shard', shards: 2 });
  const key = await readFile(signingPaths({ root }).filename);
  assert.equal(key.length, 32);
  const auth = createAuth({ database: shard.database });
  let session;
  try {
    const issued = await auth.authenticate(email, password);
    assert.equal(issued.user.role, 'admin');
    assert.equal(issued.user.emailVerifiedAt, null);
    session = issued.token;
  } finally { auth.close(); }
  const single = run(root, ['--mode','single']);
  assert.equal(single.status, 0, single.stderr);
  const updated = await loadConfiguration({ root, env: {} });
  assert.equal(updated.mode, 'single'); assert.equal(updated.shards, 1);
  assert.ok(updated.secret.equals(key));
  assert.equal((await loadConfiguration({ root, env: { WIRE_MODE:'shard', WIRE_SHARDS:'3' } })).shards, 3);
  const updatedAuth = createAuth({ database: updated.database });
  try { assert.equal(updatedAuth.session(session).user.email, email); }
  finally { updatedAuth.close(); }
  const refused = run(root, ['--admin-email','another@example.test','--admin-name','Another','--password-stdin'], password);
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /administrator already exists/i);
  const db = new DatabaseSync(updated.database,{readOnly:true});
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n, 1); }
  finally { db.close(); }
});

test('invalid shard settings fail without writing an installer manifest', async t => {
  const { filename, cleanup } = await freshDatabase();
  t.after(cleanup);
  const root = dirname(filename);
  const result = run(root, ['--mode','shard','--shards','0']);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /2 to 8 workers/);
  await assert.rejects(readFile(installationPath(root)), { code: 'ENOENT' });
});
