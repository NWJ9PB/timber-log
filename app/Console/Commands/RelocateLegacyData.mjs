import { constants, existsSync } from 'node:fs';
import { copyFile, link, lstat, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import * as sqlite from 'node:sqlite';
import { databasePaths } from '../../../config/database.mjs';
import { signingPaths } from '../../../config/app.mjs';

const accountTables = ['users', 'sessions', 'tokens', 'app_settings', 'admin_activity'];

function snapshot(db) {
  const tables = db.prepare('SELECT name FROM sqlite_schema WHERE type = ?').all('table');
  const found = new Set(tables.map(row => row.name));
  if (!found.has('users') || !found.has('sessions')) throw new Error('The legacy database does not contain accounts and sessions');
  return JSON.stringify(accountTables.filter(name => found.has(name))
    .map(name => [name, db.prepare(`SELECT * FROM ${name} ORDER BY id`).all()]));
}

export async function relocateLegacyData({ root = process.cwd(), env = process.env } = {}) {
  if (env.WIRE_DATABASE !== undefined) throw new Error('Unset WIRE_DATABASE before relocating the default database');
  const dbPaths = databasePaths({ root, env });
  const keys = signingPaths({ root });
  if (existsSync(dbPaths.canonical)) throw new Error('The new database already exists; refusing to overwrite it');
  if (!existsSync(dbPaths.legacy) || !(await lstat(dbPaths.legacy)).isFile()) throw new Error('The legacy database does not exist as a regular file');
  const hasLegacyKey = existsSync(keys.legacy);
  if (!hasLegacyKey && !env.WIRE_SECRET) throw new Error('Could not find the legacy signing key; use the existing WIRE_SECRET');
  if (hasLegacyKey && existsSync(keys.canonical) && !(await readFile(keys.canonical)).equals(await readFile(keys.legacy))) {
    throw new Error('The destination signing key is different; refusing to replace it');
  }

  await mkdir(dirname(dbPaths.canonical), { recursive: true });
  const staging = await mkdtemp(join(dirname(dbPaths.canonical), '.wire-layout-'));
  const staged = join(staging, 'database.sqlite');
  try {
    const old = new sqlite.DatabaseSync(dbPaths.legacy, { readOnly: true });
    try {
      if (typeof sqlite.backup === 'function') await sqlite.backup(old, staged);
      else old.prepare('VACUUM INTO ?').run(staged);
      const migrated = new sqlite.DatabaseSync(staged, { readOnly: true });
      try {
        if (migrated.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok' || snapshot(migrated) !== snapshot(old)) {
          throw new Error('The relocated database did not match the original; nothing was installed');
        }
      } finally { migrated.close(); }
    } finally { old.close(); }
    if (hasLegacyKey && !existsSync(keys.canonical)) {
      await mkdir(dirname(keys.canonical), { recursive: true, mode: 0o700 });
      await copyFile(keys.legacy, keys.canonical, constants.COPYFILE_EXCL);
    }
    try { await link(staged, dbPaths.canonical); }
    catch (error) {
      if (!['EPERM', 'ENOTSUP', 'EACCES'].includes(error.code)) throw error;
      await copyFile(staged, dbPaths.canonical, constants.COPYFILE_EXCL);
    }
    return { database: dbPaths.canonical, signingKey: hasLegacyKey ? keys.canonical : null };
  } finally { await rm(staging, { recursive: true, force: true, maxRetries: 3 }); }
}
