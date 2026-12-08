import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export function databasePaths({ root = process.cwd(), env = process.env } = {}) {
  const canonical = resolve(root, 'database/database.sqlite');
  const legacy = resolve(root, 'data/starter.sqlite');
  const filename = env.WIRE_DATABASE !== undefined ? resolve(root, env.WIRE_DATABASE) :
    existsSync(canonical) || !existsSync(legacy) ? canonical : legacy;
  return { filename, canonical, legacy };
}
