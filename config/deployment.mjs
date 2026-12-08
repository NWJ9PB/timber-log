import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export function installationPath(root = process.cwd()) {
  return resolve(root, 'storage/app/private/installation.json');
}

export function validateDeployment({ mode = 'single', shards } = {}) {
  if (!['single', 'main', 'shard'].includes(mode)) throw new Error('Deployment mode must be single, main, or shard');
  if (mode !== 'shard') {
    if (shards != null && String(shards) !== '1') throw new Error('Use --shards only for the supervised local shard pool');
    return { mode, shards: 1 };
  }
  const count = String(shards ?? 2);
  if (!/^[2-8]$/.test(count)) throw new Error('Shard mode requires 2 to 8 workers');
  return { mode, shards: Number(count) };
}

export async function readInstallation(root = process.cwd()) {
  let content;
  try { content = await readFile(installationPath(root), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  let settings;
  try { settings = JSON.parse(content); }
  catch { throw new Error('Installation settings are not valid JSON'); }
  if (settings?.version !== 1 || typeof settings.mode !== 'string' || !Number.isInteger(settings.shards)) throw new Error('Invalid installation settings');
  return validateDeployment(settings);
}

export async function loadDeployment({ root = process.cwd(), env = process.env } = {}) {
  const settings = await readInstallation(root);
  const mode = env.WIRE_MODE ?? settings?.mode ?? 'single';
  const shards = env.WIRE_SHARDS ?? (mode === settings?.mode ? settings.shards : undefined);
  return validateDeployment({ mode, shards });
}
