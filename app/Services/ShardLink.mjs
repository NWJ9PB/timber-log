import { createHash, createHmac, randomBytes } from 'node:crypto';
import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { same } from '../../packages/wire-node/src/protocol.mjs';
import { appModuleCatalog } from '../../modules/index.mjs';

export const controlPrefix = '/_wire_cluster';
export const forwardHeader = 'x-wire-node-forward';
export const controlHeader = 'x-wire-shard-proof';
export const replyHeader = 'x-wire-shard-reply';
export const randomId = () => randomBytes(16).toString('hex');
export const validId = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const mac = (key, ...parts) => createHmac('sha256', key).update(JSON.stringify(parts)).digest('hex');
const digest = value => createHash('sha256').update(value).digest('hex');
const runtimeSource = /\.(?:mjs|js|css|svg)$/;
const excluded = new Set(['node_modules', 'tests', 'storage', 'data', 'private', 'coverage']);

export async function hashDeploymentSources(root, paths) {
  async function collect(path, explicit) {
    const info = await lstat(join(root, path));
    if (info.isSymbolicLink()) throw new Error(`Linked deployment source must not be a symlink: ${path}`);
    if (info.isDirectory()) {
      const children = await readdir(join(root, path));
      return (await Promise.all(children.filter(name => !name.startsWith('.') && !excluded.has(name))
        .map(name => collect(`${path}/${name}`, false)))).flat();
    }
    return info.isFile() && (explicit || runtimeSource.test(path)) ? [path] : [];
  }
  for (const path of paths) if (typeof path !== 'string' || path.split('/').some(segment => !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(segment))) {
    throw new TypeError('Invalid linked deployment source path');
  }
  const files = [...new Set((await Promise.all(paths.map(path => collect(path, true)))).flat())].sort();
  const entries = await Promise.all(files.map(async path => [path, digest(await readFile(join(root, path)))]));
  return digest(JSON.stringify(entries));
}

let loadedBuild;
function deployedBuild() {
  return loadedBuild ??= hashDeploymentSources(fileURLToPath(new URL('../../', import.meta.url)), [
    'app', 'bootstrap', 'config', 'database/migrations', 'resources/css', 'resources/js', 'resources/views', 'routes', 'packages/wire-node/src',
    'public/index.mjs', 'public/images/wire-mark.svg', 'package.json', 'modules/index.mjs', 'modules/install-list.mjs', 'modules/installed.json',
    ...appModuleCatalog.packages.map(item => `modules/${item.id}`),
  ]);
}

export async function sharedIdentity(config, moduleCatalog = config.moduleCatalog ?? appModuleCatalog) {
  const file = await realpath(config.database);
  const info = await stat(file, { bigint: true });
  if (!info.isFile()) throw new Error('A linked shard needs an existing local SQLite database');
  const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  // Bind the installed catalog and protected settings without relaying credentials to the main listener.
  return mac(config.secret, 'linked-shard-database-v3', process.platform === 'win32' ? file.toLowerCase() : file,
    String(info.dev), String(info.ino), version, Boolean(config.production), config.origin || '', config.smtpUrl || '', config.mailFrom || '',
    await deployedBuild(), moduleCatalog.workerIdentity(config), config.moduleRegistry?.policy ?? null);
}

export const forwardProof = (key, id, instance) => mac(key, 'forward', id, instance);
export const probeProof = (key, id, instance, challenge) => mac(key, 'probe', id, instance, challenge);
export const signedReply = (key, nonce, payload) => mac(key, 'reply', nonce, payload);

export function verifyControl(key, path, header, payload) {
  if (typeof header !== 'string') return null;
  const parts = /^(\d{13})\.([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(header);
  if (!parts || Math.abs(Date.now() - Number(parts[1])) > 15_000) return null;
  const [_, time, nonce, proof] = parts;
  return same(proof, mac(key, 'control', path, time, nonce, payload)) ? nonce : null;
}

export async function controlCall(mainUrl, key, operation, values) {
  const path = `${controlPrefix}/${operation}`;
  const payload = JSON.stringify(values), time = String(Date.now()), nonce = randomId();
  const proof = mac(key, 'control', path, time, nonce, payload);
  let response;
  try {
    response = await fetch(mainUrl + path, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(3500),
      headers: { 'content-type': 'application/json', [controlHeader]: `${time}.${nonce}.${proof}` }, body: payload });
  } catch { throw new Error('Could not connect to the main instance'); }
  if (!response.ok) {
    await response.body?.cancel();
    const description = response.status === 401 ? 'The main instance rejected the join credential' :
      response.status === 409 ? 'Worker and main must use the same database, signing key and runtime configuration' :
      response.status === 404 ? 'The main instance did not recognize the shard request' :
      response.status === 423 ? 'That worker ID is already connected' : `The main instance declined the shard request (HTTP ${response.status})`;
    throw Object.assign(new Error(description), { status: response.status });
  }
  const body = await response.text();
  if (!same(response.headers.get(replyHeader), signedReply(key, nonce, body))) throw new Error('Could not authenticate the main instance response');
  return JSON.parse(body);
}
