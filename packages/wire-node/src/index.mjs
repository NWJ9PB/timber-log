import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Component, attach, internals } from './component.mjs';
import { decorateRoot, html, raw } from './html.mjs';
import { Synthesizers, loadSettings, memorySessionStore, persistence, saveSettings } from './persistence.mjs';
import { ValidationError, validateState } from './validation.mjs';
import { lazyMode, renderChild, renderIsland, syncProps } from './composition.mjs';
import { memoryFileStore, ruleFor, streamResponse, Transfers, uploadRules } from './transfer.mjs';
import { HttpError, bad, data, get, id, identifier, isRecord, makeSigner, pathMatches, pathParts, pathsOverlap, put,
  readJson, same, send } from './protocol.mjs';

export { Component, defineComponent } from './component.mjs';
export { html, raw, escape } from './html.mjs';
export { HttpError } from './protocol.mjs';
export { Form, ValidationError } from './validation.mjs';
export { memorySessionStore } from './persistence.mjs';
export { memoryFileStore } from './transfer.mjs';

const asset = (specifier, type) => [specifier, type];
const js = 'text/javascript; charset=utf-8';
const assets = new Map([
  ['client.mjs', asset('./client.mjs', js)], ['client.css', asset('./client.css', 'text/css; charset=utf-8')],
  ['morphdom.mjs', asset('morphdom/dist/morphdom-esm.js', js)], ['alpine.mjs', asset('@alpinejs/csp/dist/module.esm.js', js)],
  ['browser/state.mjs', asset('./browser/state.mjs', js)], ['browser/directives.mjs', asset('./browser/directives.mjs', js)],
  ['browser/navigation.mjs', asset('./browser/navigation.mjs', js)], ['browser/io.mjs', asset('./browser/io.mjs', js)],
]);
const reserved = new Set(['boot', 'mount', 'hydrate', 'dehydrate', 'render', 'rendering', 'rendered', 'updating', 'updated', 'authorize', 'exception', 'placeholder']);
const ownMethod = (Type, name) => {
  let prototype = Type.prototype;
  while (prototype && prototype !== Component.prototype) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
    if (descriptor) return typeof descriptor.value === 'function';
    prototype = Object.getPrototypeOf(prototype);
  }
  return false;
};
const modelType = (kind, value) => kind === 'json' ||
  (kind === 'array' && Array.isArray(value)) || (kind === 'object' && isRecord(value)) ||
  (kind === 'integer' && Number.isSafeInteger(value)) || (kind === 'null' && value === null) ||
  (['string', 'boolean', 'number'].includes(kind) && typeof value === kind);
const entries = value => Array.isArray(value) ? value.map(key => [key, {}]) : Object.entries(value ?? {});
const safeInteger = (value, name) => {
  if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError(`${name} must be a positive integer`);
  return value;
};
const localPath = value => typeof value === 'string' && /^\/(?!\/)[^\\\x00-\x20\x7f#]*$/.test(value);
function assetLinks(bundle) {
  return html`${(bundle.styles ?? []).map(path => html`<link rel="stylesheet" href="${path}" data-wire-asset>`)}${
    (bundle.scripts ?? []).map(path => html`<script type="module" src="${path}" data-wire-asset></script>`)}`;
}

function compileRoute(path) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || /[?#\\]/.test(path)) {
    throw new TypeError('Routes must be absolute path patterns');
  }
  const keys = [];
  const pattern = path.split('/').map(part => {
    if (!part.startsWith(':')) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const key = part.slice(1);
    if (!identifier(key) || key.includes('.') || keys.includes(key)) throw new TypeError('Invalid route parameter');
    keys.push(key);
    return '([^/]+)';
  }).join('/');
  const expression = new RegExp(`^${pattern}$`);
  return pathname => {
    const match = expression.exec(pathname);
    if (!match) return null;
    try { return Object.fromEntries(keys.map((key, i) => [key, decodeURIComponent(match[i + 1])])); }
    catch { throw new HttpError(400, 'Invalid route parameter'); }
  };
}

export class Livewire {
  #signer;
  #registry = new Map();
  #pages = new Map();
  #cache = new Map();
  #types = new Synthesizers();
  #resources = new Map();
  #styles = new Map();

  constructor({ secret = randomBytes(32), prefix = '/_wire', origin, secure = false, cookieName,
    getContext = () => ({}), middleware = [], snapshotTtl = 2 * 60 * 60 * 1000, maxBodyBytes = 512 * 1024,
    maxSnapshotBytes = 128 * 1024, onError = console.error, sessionStore = memorySessionStore(), release = '1',
    fileStore = memoryFileStore(), maxFileBytes = 10 * 1024 * 1024 } = {}) {
    if (typeof prefix !== 'string' || !/^\/[\w-]+(?:\/[\w-]+)*$/.test(prefix)) throw new TypeError('Invalid asset prefix');
    this.prefix = prefix;
    this.origin = origin ? new URL(origin).origin : null;
    this.secure = !!secure;
    this.cookieName = cookieName ?? (secure ? '__Host-wire_session' : 'wire_session');
    if (!/^[\w-]+$/.test(this.cookieName)) throw new TypeError('Invalid cookie name');
    this.getContext = getContext;
    this.middleware = [...middleware];
    this.snapshotTtl = safeInteger(snapshotTtl, 'snapshotTtl');
    this.maxBodyBytes = safeInteger(maxBodyBytes, 'maxBodyBytes');
    this.#signer = makeSigner(secret, safeInteger(maxSnapshotBytes, 'maxSnapshotBytes'));
    this.onError = onError;
    this.sessionStore = sessionStore;
    this.release = String(release);
    this.transfers = new Transfers({ store: fileStore, maxBytes: safeInteger(maxFileBytes, 'maxFileBytes'), prefix });
  }

  component(name, Type) {
    if (!identifier(name) || !(Type?.prototype instanceof Component) || this.#registry.has(name)) {
      throw new TypeError(`Invalid or duplicate component: ${name}`);
    }
    const actions = new Map(entries(Type.actions));
    for (const method of actions.keys()) {
      if (!identifier(method) || reserved.has(method) || !ownMethod(Type, method)) throw new TypeError(`Invalid action: ${method}`);
    }
    const models = Array.isArray(Type.models) ? Type.models.map(key => [key, 'json']) : Object.entries(Type.models ?? {});
    const listeners = new Map(Object.entries(Type.listeners ?? {}));
    for (const [event, method] of listeners) {
      if (!identifier(event) || !identifier(method) || reserved.has(method) || !ownMethod(Type, method)) throw new TypeError(`Invalid listener: ${event}`);
    }
    const assets = { styles: [...Type.assets?.styles ?? []], scripts: [...Type.assets?.scripts ?? []] };
    if (![...assets.styles, ...assets.scripts].every(localPath)) throw new TypeError('Assets must use same-origin paths');
    if (Type.styles != null) {
      if (typeof Type.styles !== 'string') throw new TypeError('Scoped styles must be CSS text');
      this.#styles.set(`styles/${name}.css`, `@scope ([wire\\:name="${name}"]) to ([wire\\:id]) {\n${Type.styles}\n}`);
      assets.styles.push(`${this.prefix}/styles/${name}.css`);
    }
    this.#registry.set(name, { Type, actions, models: models.map(([path, rule]) => [pathParts(path, true), rule]), assets,
      listeners, uploads: uploadRules(Type), settings: persistence(Type), locked: (Type.locked ?? []).map(path => pathParts(path, true)) });
    return this;
  }

  synthesizer(name, codec) { this.#types.add(name, codec); return this; }
  use(plugin) { plugin(this); return this; }

  resource(path, file, type = 'application/octet-stream') {
    if (!localPath(path) || path.includes('?') || path === this.prefix || path.startsWith(`${this.prefix}/`) || this.#resources.has(path) ||
      !(file instanceof URL) || file.protocol !== 'file:' || /[\r\n]/.test(type)) throw new TypeError('Invalid static resource');
    this.#resources.set(path, { file, type });
    return this;
  }

  page(pattern, name, options = {}) {
    if (!this.#registry.has(name) || this.#pages.has(pattern)) throw new TypeError(`Invalid component route: ${pattern}`);
    const { Type } = this.#registry.get(name);
    this.#pages.set(pattern, { title: Type.title, layout: Type.layout, ...options, name, match: compileRoute(pattern), key: pattern });
    return this;
  }

  assets(extra = {}) {
    return assetLinks({ styles: [`${this.prefix}/client.css`, ...extra.styles ?? []], scripts: [`${this.prefix}/client.mjs`, ...extra.scripts ?? []] });
  }

  handler(fallback) { return (req, res) => { void this.handle(req, res, fallback); }; }
  connect() { return (req, res, next) => { void this.handle(req, res, () => next()); }; }

  async handle(req, res, next) {
    const { method, headers } = req;
    let updateRequest = false, stream;
    try {
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw new HttpError(400, 'Invalid request URL');
      const url = new URL(req.url, 'http://wire.local');
      if (url.pathname === this.prefix || url.pathname.startsWith(`${this.prefix}/`)) {
        const path = url.pathname.slice(this.prefix.length + 1);
        if (assets.has(path) && ['GET', 'HEAD'].includes(method)) return await this.#asset(path, res);
        if (this.#styles.has(path) && ['GET', 'HEAD'].includes(method)) return send(res, 200, this.#styles.get(path), 'text/css; charset=utf-8');
        const [kind, fileKey] = path.split('/');
        if (['preview', 'download'].includes(kind) && method === 'GET' && path === `${kind}/${fileKey}`) {
          const session = this.#session(req, res, false);
          return await this.transfers.serve(kind, fileKey, await this.#context(req, res, session));
        }
        if (path === 'upload' && method === 'POST') {
          updateRequest = true;
          const session = this.#session(req, res, false);
          this.#checkMutation(req, session);
          const base = await this.#context(req, res, session);
          const job = this.#prepare({ snapshot: headers['x-wire-snapshot'] }, base);
          const field = url.searchParams.get('field');
          const options = ruleFor(job.definition.uploads, field);
          if (!options) throw bad('Unknown upload field');
          const context = await this.#routeContext(base, job.route, job.url, job.params, 'upload');
          const component = this.#instantiate(job.snapshot.name, job.snapshot.props, context, job.snapshot);
          if (await component.authorize?.(context) === false) throw new HttpError(403, 'Forbidden');
          return await this.transfers.upload(req, res, field, internals(component), options);
        }
        if (path !== 'update') throw new HttpError(404, 'Not found');
        updateRequest = true;
        if (method !== 'POST') { res.setHeader('Allow', 'POST'); throw new HttpError(405, 'Method not allowed'); }
        const session = this.#session(req, res, false);
        this.#checkMutation(req, session);
        const input = await readJson(req, this.maxBodyBytes);
        const context = await this.#context(req, res, session);
        if (headers.accept?.split(',').some(type => type.trim() === 'application/x-ndjson')) context.stream = stream = streamResponse(res);
        const results = await this.#updateBatch(input, context);
        if (stream) { await stream({ type: 'result', components: results }); return res.end(); }
        return send(res, 200, { components: results });
      }
      if (method === 'GET' || method === 'HEAD') {
        const resource = this.#resources.get(url.pathname);
        if (resource) {
          if (!this.#cache.has(url.pathname)) this.#cache.set(url.pathname, await readFile(resource.file));
          return send(res, 200, this.#cache.get(url.pathname), resource.type);
        }
        for (const route of this.#pages.values()) {
          const params = route.match(url.pathname);
          if (params) {
            const session = this.#session(req, res, true);
            const context = await this.#routeContext(await this.#context(req, res, session), route, url, params, 'mount');
            const props = data(await route.props?.(context) ?? params);
            const result = await this.#mount(route.name, props, context, { lazy: route.lazy });
            if (result.effects.redirect) { res.setHeader('Location', result.effects.redirect.url); return send(res, 302, '', 'text/plain'); }
            const title = typeof route.title === 'function' ? await route.title(context) : route.title ?? context.config?.name ?? 'Application';
            const assets = this.assets(context.assets);
            const layout = route.layout ?? defaultLayout;
            return send(res, 200, String(await layout({ title, content: result.html, assets, context })), 'text/html; charset=utf-8');
          }
        }
      }
      if (next) return await next(req, res);
      return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    } catch (error) {
      const failure = this.#failure(error);
      if (res.headersSent) {
        if (stream) await stream({ type: 'error', error: failure });
        if (!res.writableEnded) res.end();
        return;
      }
      return send(res, failure.status, updateRequest ? { error: failure } : failure.message,
        updateRequest ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8');
    }
  }

  #failure(error) {
    if (error instanceof HttpError && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599) {
      return { status: error.status, message: error.message };
    }
    try { this.onError(error); } catch { /* A logging failure must not escape the request. */ }
    return { status: 500, message: 'Component request failed' };
  }

  async #asset(path, res) {
    const [specifier, type] = assets.get(path);
    if (!this.#cache.has(path)) {
      const url = specifier.startsWith('.') ? new URL(specifier, import.meta.url) : new URL(import.meta.resolve(specifier));
      this.#cache.set(path, await readFile(url));
    }
    send(res, 200, this.#cache.get(path), type);
  }

  #session(req, res, create) {
    const cookie = (req.headers.cookie ?? '').split(';').map(part => part.trim()).find(part => part.startsWith(`${this.cookieName}=`));
    const [value, signature, ...rest] = cookie?.slice(this.cookieName.length + 1).split('.') ?? [];
    let sid = value;
    if (!sid || !/^[A-Za-z0-9_-]{24}$/.test(sid) || rest.length || !same(signature, this.#signer.mac('session', sid))) {
      if (!create) throw new HttpError(403, 'A valid session is required');
      sid = id();
      const current = res.getHeader('Set-Cookie');
      const newCookie = `${this.cookieName}=${sid}.${this.#signer.mac('session', sid)}; Path=/; HttpOnly; SameSite=Lax${this.secure ? '; Secure' : ''}`;
      res.setHeader('Set-Cookie', current == null ? newCookie : [...[current].flat(), newCookie]);
    }
    return { sid, csrf: this.#signer.mac('csrf', sid) };
  }

  #checkMutation(req, { csrf }) {
    const origin = this.origin ?? `${req.socket.encrypted ? 'https' : 'http'}://${req.headers.host}`;
    if ((req.headers.origin !== undefined && req.headers.origin !== origin) ||
      req.headers['sec-fetch-site'] === 'cross-site' || !same(req.headers['x-wire-csrf'], csrf)) {
      throw new HttpError(403, 'CSRF check failed');
    }
  }

  async #context(req, res, session) {
    const values = await this.getContext(req, res) ?? {};
    const identity = values.identity == null ? null : this.#signer.mac('identity', String(values.identity));
    return { ...values, req, res, ...session, identity, app: this, assets: { styles: new Set(), scripts: new Set() } };
  }

  async #routeContext(base, route, url, params, phase) {
    const context = { ...base, route: route.key, url, params, phase };
    for (const check of [...this.middleware, ...[route.middleware ?? []].flat()]) {
      if (await check(context) === false) throw new HttpError(403, 'Forbidden');
    }
    return context;
  }

  #instantiate(name, props, context, previous, options = {}) {
    const definition = this.#registry.get(name);
    if (!definition) throw new HttpError(404, 'Component not found');
    for (const kind of ['styles', 'scripts']) for (const path of definition.assets[kind]) context.assets[kind].add(path);
    const instance = new definition.Type();
    const clone = value => { const encoded = this.#types.encode(value); return this.#types.decode(encoded.value, encoded.types); };
    const defaults = clone(instance.state);
    if (previous) { instance.state = this.#types.decode(previous.state, previous.types ?? {}); instance.errors = data(previous.errors); }
    const record = { id: previous?.id ?? id(), name, definition, props, context, previous, skip: false, defaults, clone, computed: new Map(),
      parent: options.parent ?? previous?.parent ?? null, model: options.model ?? previous?.model ?? null,
      depth: options.depth ?? previous?.depth ?? 0, childTokens: options.childTokens ?? new Map(), childKeys: new Set(),
      lazy: previous ? previous.lazy : lazyMode(options.lazy ?? definition.Type.lazy), children: new Map(),
      islandTarget: options.island ?? null, islandModes: {}, effects: { events: [] }, returns: [],
      transfers: this.transfers, downloads: [], streamBytes: 0, actionErrors: {} };
    record.child = (name, props, options) => renderChild(record, instance, name, props, options, {
      definition: name => this.#registry.get(name), check: (...args) => this.#verifyUpdate(...args),
      digest: (...args) => this.#signer.mac('child', ...args), instantiate: (...args) => this.#instantiate(...args),
      hydrate: child => this.#hydrate(child), start: child => this.#start(child), finish: (...args) => this.#finish(...args),
    });
    record.island = (...args) => renderIsland(instance, ...args);
    attach(instance, record);
    return instance;
  }

  async #mount(name, props, context, options) {
    const instance = this.#instantiate(name, props, context, undefined, options);
    if (await instance.authorize?.(context) === false) throw new HttpError(403, 'Forbidden');
    if (!internals(instance).lazy) await this.#start(instance);
    return this.#finish(instance, true);
  }

  async #start(instance) {
    const r = internals(instance);
    const { context, props } = r;
    await instance.boot?.(context);
    await instance.mount?.(props);
    await loadSettings(r, instance.state, this.sessionStore);
    syncProps(instance, r.modelValue);
  }

  async #hydrate(instance) {
    const r = internals(instance);
    await instance.boot?.(r.context);
    await instance.hydrate?.();
    await loadSettings(r, instance.state, this.sessionStore);
  }

  async #finish(instance, initial = false) {
    const r = internals(instance);
    const didRender = (initial || !r.skip) && !r.islandTarget;
    let markup = null;
    if (r.lazy) markup = await instance.placeholder?.(r.props) ?? html`<div role="status">Loading…</div>`;
    else if (r.islandTarget && !r.skip) {
      r.children = new Map(Object.entries(r.previous?.children ?? {}));
      r.islandModes = { ...r.previous?.islandModes };
      r.effects.island = { name: r.islandTarget, html: String(await renderIsland(instance, r.islandTarget)) };
    } else if (didRender) {
      await instance.rendering?.();
      markup = await instance.render();
      await instance.rendered?.(markup);
    }
    if (!r.lazy) await instance.dehydrate?.();
    if (!isRecord(instance.state) || !isRecord(instance.errors)) throw new TypeError('State and errors must be records');
    const encoded = this.#types.encode(instance.state);
    if (!r.lazy) await saveSettings(r, encoded.value, this.sessionStore, initial);
    for (const args of r.downloads) await this.transfers.download(r, ...args);
    const snapshot = this.#signer.issue('component', r.context.sid, {
      version: 1, release: this.release, id: r.id, name: r.name, expires: Date.now() + this.snapshotTtl, identity: r.context.identity,
      route: r.context.route, url: `${r.context.url.pathname}${r.context.url.search}`, props: data(r.props),
      state: encoded.value, types: encoded.types, errors: data(instance.errors), assets: r.definition.assets,
      parent: r.parent, depth: r.depth, model: r.model, lazy: r.lazy,
      children: didRender || r.islandTarget && !r.skip ? Object.fromEntries(r.children) : r.previous?.children ?? {},
      islandModes: didRender || r.islandTarget && !r.skip ? r.islandModes : r.previous?.islandModes ?? {},
      listeners: [...r.definition.listeners.keys()], asyncActions: [...r.definition.actions].filter(([, options]) => options?.async === true).map(([method]) => method),
    });
    const result = { id: r.id, snapshot, html: null, effects: r.effects, returns: r.returns, actionErrors: r.actionErrors };
    if (didRender) result.html = decorateRoot(markup, { 'wire:id': r.id, 'wire:name': r.name,
      'wire:snapshot': snapshot, 'wire:csrf': r.context.csrf, 'wire:endpoint': this.prefix,
      ...(r.lazy ? { 'wire:lazy': r.lazy } : {}), ...(r.definition.Type.isolate || r.lazy ? { 'wire:isolate': '' } : {}) });
    return result;
  }

  #decode(token, context) {
    const snapshot = this.#signer.read('component', context.sid, token);
    if (snapshot.version !== 1 || snapshot.identity !== context.identity) throw new HttpError(403, 'Invalid component identity');
    if (snapshot.release !== this.release) throw new HttpError(409, 'Component release changed; refresh the page');
    return snapshot;
  }

  #verifyUpdate(definition, state, path, value, types = {}) {
    const parts = pathParts(path);
    const rule = definition.models.find(([pattern]) => pathMatches(pattern, parts))?.[1];
    if (rule === undefined || definition.locked.some(pattern => pathsOverlap(pattern, parts))) throw bad('Property is not writable');
    if (this.#types.isTyped(types, parts)) throw bad('Synthesized state is not client-writable');
    if (get(state, parts) === undefined) throw bad('Unknown property');
    const clean = data(value);
    const kind = isRecord(rule) ? rule.type ?? 'json' : rule;
    if (!(clean === null && rule?.nullable === true) && !modelType(kind, clean)) throw bad('Property value has the wrong type');
    return [parts, clean];
  }

  #prepare(packet, context) {
    if (!isRecord(packet)) throw bad('Invalid component request');
    const snapshot = this.#decode(packet.snapshot, context);
    const definition = this.#registry.get(snapshot.name);
    const route = this.#pages.get(snapshot.route);
    if (!definition || !route) throw new HttpError(404, 'Component route not found');
    const url = new URL(snapshot.url, 'http://wire.local');
    const params = route.match(url.pathname);
    if (!params) throw new HttpError(403, 'Invalid component route');
    const { updates = [], calls = [], children = [] } = packet;
    if (!Array.isArray(children) || children.length > 64) throw bad('Invalid child list');
    const childTokens = new Map(children.map(token => { const value = this.#decode(token, context); return [value.id, value]; }));
    if (!Array.isArray(updates) || updates.length > 100 || !Array.isArray(calls) || calls.length > 25) throw bad('Invalid update or action list');
    const changes = updates.map(change => {
      if (!Array.isArray(change) || change.length !== 2) throw bad('Invalid property update');
      return this.#verifyUpdate(definition, snapshot.state, ...change, snapshot.types);
    });
    const actions = calls.map(call => {
      if (!isRecord(call) || typeof call.method !== 'string' || !Array.isArray(call.args ?? []) || (call.args?.length ?? 0) > 25) throw bad('Invalid action');
      const args = data(call.args ?? []);
      if (call.method === '$refresh' && !args.length) return [call.method, args];
      if (call.method === '$load' && snapshot.lazy && !args.length) return [call.method, args];
      if (call.method === '$event' && args.length === 2 && definition.listeners.has(args[0])) return [call.method, args];
      if (call.method === '$set' && args.length === 2) {
        this.#verifyUpdate(definition, snapshot.state, ...args, snapshot.types);
      } else if (call.method === '$toggle' && args.length === 1 && typeof get(snapshot.state, args[0]) === 'boolean') {
        this.#verifyUpdate(definition, snapshot.state, args[0], false, snapshot.types);
      } else if (!definition.actions.has(call.method)) throw bad('Action is not callable');
      return [call.method, args];
    });
    const detached = packet.async === true;
    const island = packet.island ?? null;
    if (island != null && (!identifier(island) || !Object.hasOwn(snapshot.islandModes ?? {}, island))) throw bad('Unknown island');
    if (snapshot.lazy && (changes.length || actions.length !== 1 || actions[0][0] !== '$load' || island != null || detached)) throw bad('Component is not loaded');
    if (detached && (changes.length || actions.length !== 1 || definition.actions.get(actions[0][0])?.async !== true)) throw bad('Action is not async');
    return { token: packet.snapshot, snapshot, definition, route, url, params, changes, actions, detached, childTokens, island,
      renderless: packet.renderless === true };
  }

  async #apply(instance, parts, value) {
    const path = parts.join('.');
    await instance.updating?.(path, value);
    put(instance.state, parts, value);
    await instance.updated?.(path, value);
    const auto = instance.constructor.validateOnUpdate;
    if (auto === true || (Array.isArray(auto) && auto.some(pattern => pathsOverlap(pathParts(pattern, true), parts)))) {
      await validateState(instance, { only: path, throwOnFailure: false });
    }
  }

  async #execute(job, base) {
    const { snapshot, route, url, params, changes, actions, definition } = job;
    const context = await this.#routeContext(base, route, url, params, 'update');
    const instance = this.#instantiate(snapshot.name, data(snapshot.props), context, snapshot, { childTokens: job.childTokens, island: job.island });
    const record = internals(instance);
    if (await instance.authorize?.(context) === false) throw new HttpError(403, 'Forbidden');
    if (snapshot.lazy) {
      record.previous = null; record.lazy = null;
      record.modelValue = record.model ? get(instance.state, record.model.prop) : undefined;
      await this.#start(instance);
      return this.#finish(instance, true);
    }
    await this.#hydrate(instance);
    try {
      for (const [parts, value] of changes) await this.#apply(instance, parts, value);
      for (const [index, [method, args]] of actions.entries()) {
        let value;
        if (method === '$set' || method === '$toggle') {
          const update = method === '$set' ? args[1] : !get(instance.state, args[0]);
          const [parts, clean] = this.#verifyUpdate(definition, instance.state, args[0], update);
          await this.#apply(instance, parts, clean);
        } else if (method === '$event') {
          value = await instance[definition.listeners.get(args[0])](args[1]);
        } else if (method !== '$refresh') {
          const action = definition.actions.get(method);
          if (await action?.authorize?.(context, instance, args) === false) throw new HttpError(403, 'Forbidden');
          if (action?.transition === false) instance.skipTransition();
          else if (action?.transition != null) instance.transition(action.transition);
          try { value = await instance[method](...args); }
          catch (error) {
            if (!(error instanceof ValidationError)) throw error;
            if (action?.json) record.actionErrors[index] = data(error.errors);
          }
        }
        record.returns.push(value === undefined ? null : this.#types.encode(value).value);
      }
    } catch (error) {
      if (!(error instanceof ValidationError) && await instance.exception?.(error) !== true) throw error;
    }
    if (job.detached) {
      for (const args of record.downloads) await this.transfers.download(record, ...args);
      return { id: record.id, snapshot: job.token, html: null, effects: record.effects, returns: record.returns, actionErrors: record.actionErrors };
    }
    if (job.renderless || (actions.length && actions.every(([method]) => {
      const options = definition.actions.get(method); return options?.render === false || options?.json === true;
    }))) instance.skipRender();
    return this.#finish(instance);
  }

  async #updateBatch(input, base) {
    if (!isRecord(input) || !Array.isArray(input.components) || !input.components.length || input.components.length > 32) throw bad('Invalid component batch');
    const jobs = input.components.map(packet => this.#prepare(packet, base));
    if (new Set(jobs.map(job => job.snapshot.id)).size !== jobs.length) throw bad('Duplicate component request');
    for (const job of jobs) {
      const updates = [...job.changes, ...job.actions.filter(([method]) => method === '$set').map(([, [path, value]]) => [pathParts(path), value])];
      for (const [parts, value] of updates) if (ruleFor(job.definition.uploads, parts)) {
        await this.transfers.check({ id: job.snapshot.id, context: base }, parts.join('.'), value);
      }
    }
    return Promise.all(jobs.map(async job => {
      try { return await this.#execute(job, base); }
      catch (error) { return { id: job.snapshot.id, error: this.#failure(error) }; }
    }));
  }
}

export const createLivewire = options => new Livewire(options);
export function defaultLayout({ title, content, assets }) {
  return `<!doctype html>${html`<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>${assets}</head><body>${raw(content)}</body></html>`}`;
}
