import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const segment = /^(?:[a-zA-Z_][\w-]*|0|[1-9]\d{0,5})$/;
const base64 = /^[A-Za-z0-9_-]+$/;

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const bad = message => new HttpError(422, message);
export const isRecord = value => !!value && typeof value === 'object' &&
  [null, Object.prototype].includes(Object.getPrototypeOf(value));
export const id = () => randomBytes(18).toString('base64url');
export const identifier = value => typeof value === 'string' && /^[a-zA-Z][\w.-]{0,95}$/.test(value) && !forbidden.has(value);

export function data(value, depth = 0) {
  if (depth > 32) throw bad('Data is nested too deeply');
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map(item => data(item, depth + 1));
  if (!isRecord(value)) throw bad('Expected JSON-compatible data');
  const copy = {};
  for (const key of Object.keys(value)) {
    if (forbidden.has(key)) throw bad('Disallowed data key');
    copy[key] = data(value[key], depth + 1);
  }
  return copy;
}

export function pathParts(path, wildcard = false) {
  if (typeof path !== 'string' || !path || path.length > 256) throw bad('Invalid property path');
  const parts = path.split('.');
  if (parts.length > 20 || parts.some(p => !(segment.test(p) || (wildcard && p === '*')) || forbidden.has(p))) {
    throw bad('Invalid property path');
  }
  return parts;
}

function owns(node, part) {
  return (Array.isArray(node) || isRecord(node)) && Object.hasOwn(node, part) && part !== 'length';
}
export function get(object, path) {
  const parts = Array.isArray(path) ? path : pathParts(path);
  for (const part of parts) {
    if (!owns(object, part)) return undefined;
    object = object[part];
  }
  return object;
}
export function put(object, path, value) {
  const parts = Array.isArray(path) ? path : pathParts(path);
  const leaf = parts.at(-1);
  const parent = get(object, parts.slice(0, -1));
  if (!owns(parent, leaf)) throw bad('Unknown property');
  parent[leaf] = value;
}
export const pathMatches = (pattern, parts) => pattern.length === parts.length &&
  pattern.every((p, i) => p === '*' || p === parts[i]);
export const pathsOverlap = (a, b) => a.slice(0, Math.min(a.length, b.length)).every((p, i) => p === '*' || b[i] === '*' || p === b[i]);

export function same(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function makeSigner(secret, maxBytes) {
  const key = typeof secret === 'string' ? Buffer.from(secret) : secret;
  if (!(key instanceof Uint8Array) || key.byteLength < 32) throw new TypeError('Use a secret of at least 32 bytes');
  const mac = (...parts) => createHmac('sha256', key).update(JSON.stringify(parts)).digest('base64url');
  const invalid = () => new HttpError(403, 'Invalid or expired signed data');
  return {
    mac,
    issue(scope, session, value) {
      const encoded = Buffer.from(JSON.stringify(value));
      if (encoded.length > maxBytes) throw new HttpError(413, 'Component state is too large');
      const body = encoded.toString('base64url');
      return `${body}.${mac(scope, session, body)}`;
    },
    read(scope, session, token) {
      if (typeof token !== 'string' || token.length > Math.ceil(maxBytes * 4 / 3) + 44) throw invalid();
      const [body, signature, ...extra] = token.split('.');
      if (!signature || extra.length || !base64.test(body) || !same(signature, mac(scope, session, body))) throw invalid();
      let value;
      try { value = JSON.parse(Buffer.from(body, 'base64url').toString()); } catch { throw invalid(); }
      if (!isRecord(value) || !Number.isSafeInteger(value.expires) || value.expires <= Date.now()) throw invalid();
      return value;
    },
  };
}

export async function readBody(req, limit) {
  if (Number(req.headers['content-length']) > limit) {
    req.resume(); throw new HttpError(413, 'Request body is too large');
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) { req.resume(); throw new HttpError(413, 'Request body is too large'); }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export async function readJson(req, limit) {
  if ((req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'Expected application/json');
  }
  const body = await readBody(req, limit);
  try { return JSON.parse(body.toString()); } catch { throw new HttpError(400, 'Invalid JSON'); }
}

export function send(res, status, content, type = 'application/json; charset=utf-8') {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin' });
  res.end(type.startsWith('application/json') ? JSON.stringify(content) : content);
}
