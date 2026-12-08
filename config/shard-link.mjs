import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';

export function normalizeMainUrl(value) {
  const valid = typeof value === 'string' && /^http:\/\/(?:127\.0\.0\.1|localhost):([1-9][0-9]{0,4})\/?$/.exec(value);
  if (!valid || Number(valid[1]) > 65535) throw new Error('Use a loopback HTTP URL with an explicit port for the main instance (for example http://127.0.0.1:3000)');
  return `http://127.0.0.1:${valid[1]}`;
}

export function validateWorkerId(value) {
  if (typeof value !== 'string' || value === 'main' || value.length > 32 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value)) {
    throw new Error('Choose a worker ID of up to 32 lowercase letters, digits, or hyphens, starting with a letter');
  }
  return value;
}

export const joinKeyPath = (root = process.cwd()) => resolve(root, 'storage/app/private/shard-join.key');
const workerPath = (root, id) => resolve(root, 'storage/app/private/workers', `${validateWorkerId(id)}.json`);

export async function readJoinKey(filename) {
  let content;
  try { content = await readFile(filename, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') throw new Error('Join credential not found; run setup on the main instance or provide its private key file'); throw error; }
  const hex = content.trim();
  if (!/^[a-fA-F0-9]{64}$/.test(hex)) throw new Error('Invalid join credential file');
  return Buffer.from(hex, 'hex');
}

export async function ensureMainJoinKey(root = process.cwd()) {
  const filename = joinKeyPath(root);
  await mkdir(dirname(filename), { recursive: true, mode: 0o700 });
  try { await writeFile(filename, randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  await readJoinKey(filename);
  return filename;
}

export function workerProfile({ id, mainUrl, joinKeyFile }, root = process.cwd()) {
  return { version: 1, id: validateWorkerId(id), mainUrl: normalizeMainUrl(mainUrl),
    joinKeyFile: joinKeyFile === undefined ? joinKeyPath(root) : resolve(root, joinKeyFile) };
}

export async function readWorkerProfile(id, root = process.cwd()) {
  const filename = workerPath(root, id);
  let raw;
  try { raw = await readFile(filename, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') throw new Error(`No profile for worker ${id}; run setup in worker mode first`); throw error; }
  let values;
  try { values = JSON.parse(raw); } catch { throw new Error('Worker profile is not valid JSON'); }
  if (values?.version !== 1 || values.id !== id || typeof values.joinKeyFile !== 'string' || !isAbsolute(values.joinKeyFile)) throw new Error('Invalid worker profile');
  return workerProfile(values, root);
}

export async function saveWorkerProfile(profile, root = process.cwd()) {
  const target = workerPath(root, profile.id);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const staged = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(staged, JSON.stringify(profile, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    await rename(staged, target);
  } finally { await rm(staged, { force: true }); }
}
