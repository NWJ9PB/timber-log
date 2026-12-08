import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

async function adminDatabase(t) {
  const scratch = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'hermes', 'cache', 'scratch') : tmpdir();
  const directory = await mkdtemp(join(scratch, 'wire-admin-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  return join(directory, 'starter.sqlite');
}

test('operator grant migrates a legacy database and only promotes the named existing account', async t => {
  const filename = await adminDatabase(t);
  const db = new DatabaseSync(filename);
  try {
    db.exec(`CREATE TABLE users (id TEXT NOT NULL PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      hash TEXT NOT NULL, theme TEXT NOT NULL DEFAULT 'system', verified_at INTEGER, created_at INTEGER NOT NULL) STRICT;`);
    const add = db.prepare('INSERT INTO users(id,name,email,hash,verified_at,created_at) VALUES(?,?,?,?,?,?)');
    add.run('one', 'One', 'one@example.test', '', 1000, 1000);
    add.run('two', 'Two', 'two@example.test', '', null, 1000);
  } finally { db.close(); }
  const { grantAdmin } = await import('../../app/Console/Commands/GrantAdmin.mjs');
  assert.throws(() => grantAdmin('missing@example.test', { filename }), /not found/);
  assert.deepEqual(grantAdmin('one@example.test', { filename }), { email: 'one@example.test', role: 'admin', verified: true });
  assert.equal(grantAdmin('one@example.test', { filename }).role, 'admin');
  const reopened = new DatabaseSync(filename, { readOnly: true });
  try {
    assert.deepEqual(reopened.prepare('SELECT id, role FROM users ORDER BY id').all().map(row => [row.id, row.role]), [['one', 'admin'], ['two', 'member']]);
  } finally { reopened.close(); }
});
