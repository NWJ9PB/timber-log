import { data, get, isRecord, pathParts, pathsOverlap, put } from './protocol.mjs';

export class Synthesizers {
  #custom = new Map();
  constructor() {
    this.add('date', { test: v => v instanceof Date, dehydrate: v => v.toISOString(), hydrate: v => new Date(v) });
    this.add('map', { test: v => v instanceof Map, dehydrate: v => [...v], hydrate: v => new Map(v) });
    this.add('set', { test: v => v instanceof Set, dehydrate: v => [...v], hydrate: v => new Set(v) });
    this.add('bigint', { test: v => typeof v === 'bigint', dehydrate: v => v.toString(), hydrate: v => BigInt(v) });
  }
  add(name, codec) {
    if (!/^[a-z][\w-]{0,32}$/.test(name) || this.#custom.has(name) ||
      ['test', 'dehydrate', 'hydrate'].some(key => typeof codec?.[key] !== 'function')) throw new TypeError('Invalid synthesizer');
    this.#custom.set(name, codec);
  }
  encode(value) {
    const types = {};
    const visit = (value, path, codeable = true) => {
      if (path.length > 32) throw new TypeError('Invalid nested state');
      if (codeable) for (const [name, codec] of this.#custom) if (codec.test(value)) {
        types[JSON.stringify(path)] = name;
        return visit(codec.dehydrate(value), path, false);
      }
      if (Array.isArray(value)) return value.map((item, i) => visit(item, [...path, String(i)]));
      if (isRecord(value)) return dataRecord(value, (v, key) => visit(v, [...path, key]));
      return data(value);
    };
    return { value: visit(value, []), types };
  }
  decode(value, types) {
    const visit = (value, path) => {
      let decoded = value;
      if (Array.isArray(value)) decoded = value.map((item, i) => visit(item, [...path, String(i)]));
      else if (isRecord(value)) decoded = dataRecord(value, (v, key) => visit(v, [...path, key]));
      const name = types[JSON.stringify(path)];
      if (name === undefined) return decoded;
      if (!this.#custom.has(name)) throw new TypeError('Snapshot synthesizer is not registered');
      return this.#custom.get(name).hydrate(decoded);
    };
    return visit(value, []);
  }
  isTyped(types, parts) { return Object.keys(types).some(path => pathsOverlap(JSON.parse(path), parts)); }
}

function dataRecord(value, map) {
  return Object.fromEntries(Object.entries(value).map(([key, value]) => {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw new TypeError('Disallowed state key');
    return [key, map(value, key)];
  }));
}

export function memorySessionStore({ max = 1024, ttl = 24 * 60 * 60 * 1000 } = {}) {
  if (!Number.isSafeInteger(max) || max < 1 || !Number.isSafeInteger(ttl) || ttl < 1) throw new TypeError('Invalid session store limits');
  const sessions = new Map();
  return {
    get(scope, key) {
      const entry = sessions.get(scope);
      if (!entry) return;
      if (entry.expires <= Date.now()) { sessions.delete(scope); return; }
      const value = entry.values.get(key);
      return value === undefined ? undefined : data(value);
    },
    set(scope, key, value) {
      let entry = sessions.get(scope);
      if (!entry || entry.expires <= Date.now()) entry = { values: new Map() };
      entry.expires = Date.now() + ttl;
      entry.values.set(key, data(value));
      sessions.delete(scope);
      sessions.set(scope, entry);
      if (sessions.size > max) sessions.delete(sessions.keys().next().value);
    },
    delete(scope) { sessions.delete(scope); },
  };
}

const encodeQuery = value => value == null ? null : typeof value === 'object' ? JSON.stringify(data(value)) : String(value);
function decodeQuery(value, defaultValue) {
  if (typeof defaultValue === 'number') return value.trim() && Number.isFinite(Number(value)) ? Number(value) : defaultValue;
  if (typeof defaultValue === 'boolean') return value === 'true' || value === '1' ? true : value === 'false' || value === '0' ? false : defaultValue;
  if (defaultValue != null && typeof defaultValue === 'object') {
    try {
      const parsed = data(JSON.parse(value));
      return (Array.isArray(defaultValue) ? Array.isArray(parsed) : isRecord(parsed)) ? parsed : defaultValue;
    } catch { return defaultValue; }
  }
  return value;
}

export function persistence(Type) {
  const session = (Array.isArray(Type.session) ? Type.session.map(path => [path, path]) : Object.entries(Type.session ?? {}))
    .map(([path, key]) => [pathParts(path), String(key)]);
  const url = Object.entries(Type.url ?? {}).map(([path, setting]) => {
    const options = typeof setting === 'string' ? { as: setting } : setting ?? {};
    const key = options.as ?? path;
    if (!/^[\w.-]{1,96}$/.test(key)) throw new TypeError('Invalid query-string parameter');
    return { parts: pathParts(path), key, ...options };
  });
  return { session, url };
}

export async function loadSettings(record, state, store) {
  const scope = JSON.stringify([record.context.sid, record.context.identity, record.name]);
  record.sessionScope = scope;
  record.sessionBefore = new Map();
  for (const [parts, key] of record.definition.settings.session) {
    if (!record.previous) {
      const stored = await store.get(scope, key);
      if (stored !== undefined) put(state, parts, data(stored));
    }
  }
  for (const { parts, key } of record.definition.settings.url) {
    if (!record.previous && record.context.url.searchParams.has(key)) {
      put(state, parts, decodeQuery(record.context.url.searchParams.get(key), get(state, parts)));
    }
  }
  for (const [parts, key] of record.definition.settings.session) record.sessionBefore.set(key, JSON.stringify(data(get(state, parts))));
}

export async function saveSettings(record, state, store, initial) {
  const original = record.previous?.state;
  const effects = [];
  for (const { parts, key, except, keep, history } of record.definition.settings.url) {
    const next = get(state, parts);
    if (initial || JSON.stringify(get(original, parts)) === JSON.stringify(next)) continue;
    const value = !keep && JSON.stringify(next) === JSON.stringify(except ?? get(record.defaults, parts)) ? null : encodeQuery(next);
    effects.push({ key, value, push: !!history });
    if (value === null) record.context.url.searchParams.delete(key);
    else record.context.url.searchParams.set(key, value);
  }
  if (effects.length) record.effects.url = effects;
  for (const [parts, key] of record.definition.settings.session) {
    const value = data(get(state, parts));
    if (record.sessionBefore.get(key) !== JSON.stringify(value)) await store.set(record.sessionScope, key, value);
  }
}
