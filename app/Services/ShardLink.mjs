import { createHmac, randomBytes } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { same } from '../../packages/wire-node/src/protocol.mjs';

export const controlPrefix = '/_wire_cluster';
export const forwardHeader = 'x-wire-node-forward';
export const controlHeader = 'x-wire-shard-proof';
export const replyHeader = 'x-wire-shard-reply';
export const randomId = () => randomBytes(16).toString('hex');
export const validId = value => typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const mac = (key, ...parts) => createHmac('sha256', key).update(JSON.stringify(parts)).digest('hex');

export async function sharedIdentity(config) {
  const file = await realpath(config.database);
  const info = await stat(file, { bigint: true });
  if (!info.isFile()) throw new Error('A linked shard needs an existing local SQLite database');
  const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  return mac(config.secret, 'linked-shard-database-v1', process.platform === 'win32' ? file.toLowerCase() : file,
    String(info.dev), String(info.ino), version, Boolean(config.production), config.origin || '', config.smtpUrl || '', config.mailFrom || '');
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
