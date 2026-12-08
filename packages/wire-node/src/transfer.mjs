import { once } from 'node:events';
import { bad, HttpError, id, pathParts, pathMatches, readBody, send } from './protocol.mjs';

const noFile = () => new HttpError(404, 'File not found');
const knownId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{24}$/.test(value);
function filename(input) {
  if (typeof input !== 'string' || !input || input.length > 200 || /[\/\\\x00-\x1f\x7f]/.test(input) || input === '..' || input === '.') throw bad('Invalid filename');
  return input;
}
function imageType(buffer) {
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (['GIF87a', 'GIF89a'].includes(buffer.toString('ascii', 0, 6))) return 'image/gif';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export function uploadRules(Type) {
  return Object.entries(Type.uploads ?? {}).map(([path, options]) => [pathParts(path, true), options ?? {}]);
}
export const ruleFor = (rules, path) => rules.find(([pattern]) => pathMatches(pattern, Array.isArray(path) ? path : pathParts(path)))?.[1];

export function memoryFileStore({ maxBytes = 32 * 1024 * 1024, maxFiles = 256, ttl = 20 * 60 * 1000 } = {}) {
  const files = new Map();
  let total = 0;
  const remove = key => { const entry = files.get(key); if (!entry) return; total -= entry.bytes.length; files.delete(key); };
  const trim = () => { for (const [key, value] of files) if (value.expires <= Date.now()) remove(key); };
  return {
    put(entry) {
      trim();
      if (files.size >= maxFiles || total + entry.bytes.length > maxBytes) throw new HttpError(507, 'Temporary file capacity reached');
      const key = id();
      files.set(key, { ...entry, expires: Date.now() + ttl });
      total += entry.bytes.length;
      return key;
    },
    get(key) { trim(); return files.get(key); },
    take(key, accepts) {
      trim(); const file = files.get(key);
      if (!file || !accepts(file)) return;
      remove(key); return file;
    },
    delete: remove,
  };
}

export class Transfers {
  #taking = new Set();
  constructor({ store, maxBytes, prefix }) { this.store = store; this.maxBytes = maxBytes; this.prefix = prefix; }
  async upload(req, res, field, record, options) {
    let name;
    try { name = filename(decodeURIComponent(req.headers['x-wire-filename'] ?? '')); } catch { throw bad('Invalid filename'); }
    const limit = Math.min(this.maxBytes, Number.isSafeInteger(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : this.maxBytes);
    const bytes = await readBody(req, limit);
    const image = imageType(bytes);
    const type = image ?? 'application/octet-stream';
    if ((options.image && !image) || (Array.isArray(options.types) && !options.types.includes(type))) throw bad('File type is not allowed');
    const binding = { sid: record.context.sid, identity: record.context.identity, component: record.id, field };
    const key = await this.store.put({ kind: 'upload', ...binding, name, bytes, type, image });
    send(res, 201, { id: key, name, size: bytes.length, type, preview: image ? `${this.prefix}/preview/${key}` : null });
  }
  async check(record, field, value) {
    if (value == null) return null;
    const keys = Array.isArray(value) ? value : [value];
    if (keys.length > 12 || new Set(keys).size !== keys.length) throw bad('Invalid uploads');
    const files = [];
    for (const key of keys) {
      const file = knownId(key) ? await this.store.get(key) : null;
      if (!file || file.kind !== 'upload' || file.sid !== record.context.sid || file.identity !== record.context.identity ||
          file.component !== record.id || file.field !== field) throw bad('Invalid temporary upload');
      files.push(Object.freeze({ id: key, name: file.name, size: file.bytes.length, type: file.type, image: !!file.image,
        bytes: () => Buffer.from(file.bytes), preview: file.image ? `${this.prefix}/preview/${key}` : null }));
    }
    return Array.isArray(value) ? files : files[0];
  }
  async download(record, name, bytes) {
    name = filename(name);
    if (!(typeof bytes === 'string' || bytes instanceof Uint8Array)) throw new TypeError('Download content must be bytes or text');
    if ((typeof bytes === 'string' ? Buffer.byteLength(bytes) : bytes.length) > this.maxBytes) throw new HttpError(413, 'Download too large');
    const key = await this.store.put({ kind: 'download', sid: record.context.sid, identity: record.context.identity, name, bytes: Buffer.from(bytes) });
    (record.effects.downloads ??= []).push(`${this.prefix}/download/${key}`);
  }
  async serve(kind, key, context) {
    const wantDownload = kind === 'download';
    const accepts = file => file.sid === context.sid && file.identity === context.identity &&
      (wantDownload ? file.kind === 'download' : file.kind === 'upload' && !!file.image);
    if (!knownId(key)) throw noFile();
    let file;
    if (wantDownload && this.store.take) file = await this.store.take(key, accepts);
    else if (wantDownload) {
      if (this.#taking.has(key)) throw noFile();
      this.#taking.add(key);
      try {
        file = await this.store.get(key);
        if (file && accepts(file)) await this.store.delete(key);
      } finally { this.#taking.delete(key); }
    } else file = await this.store.get(key);
    if (!file || !accepts(file)) throw noFile();
    const encoded = encodeURIComponent(file.name).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16));
    context.res.setHeader('Content-Disposition', `${wantDownload ? 'attachment' : 'inline'}; filename*=UTF-8''${encoded}`);
    context.res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    context.res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    send(context.res, 200, file.bytes, wantDownload ? 'application/octet-stream' : file.type);
  }
}

export function streamResponse(res) {
  let ready = false;
  return async message => {
    if (res.destroyed || res.writableEnded) return;
    if (!ready) {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store, no-transform',
        'X-Content-Type-Options': 'nosniff', 'X-Accel-Buffering': 'no', Vary: 'Accept' });
      ready = true;
    }
    if (!res.write(JSON.stringify(message) + '\n')) {
      const aborter = new AbortController();
      const close = () => aborter.abort();
      res.once('close', close);
      try { if (!res.destroyed) await once(res, 'drain', { signal: aborter.signal }); }
      catch (error) { if (error.name !== 'AbortError') throw error; }
      finally { res.off('close', close); }
    }
  };
}
