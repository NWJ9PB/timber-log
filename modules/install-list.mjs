import { readFileSync } from 'node:fs';

export const validPackageId = id => typeof id === 'string' && id.length <= 64 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id);

export function installedModuleIds(directory) {
  let ids;
  try { ids = JSON.parse(readFileSync(new URL('installed.json', directory), 'utf8')); }
  catch { throw new Error('Expected a JSON install list at modules/installed.json.'); }
  if (!Array.isArray(ids) || ids.some(id => !validPackageId(id)) || new Set(ids).size !== ids.length) {
    throw new Error('modules/installed.json must list distinct, valid package IDs.');
  }
  return Object.freeze(ids);
}

export async function loadInstalledModules(directory) {
  const entries = await Promise.all(installedModuleIds(directory).map(async id => {
    const { default: manifest } = await import(new URL(`${id}/module.mjs`, directory).href);
    if (manifest?.id !== id) throw new Error(`modules/${id}/module.mjs must declare package ID ${id}.`);
    return manifest;
  }));
  return Object.freeze(entries);
}
