import morphdom from './morphdom.mjs';
import Alpine from './alpine.mjs';
import { ROOT, copy, decode, directive, equal, findDirective, get, owner, parseAction, scoped, set } from './browser/state.mjs';
import { registerDirective, updateBindings } from './browser/directives.mjs';
import { highlight, makeNavigation, queryEffects } from './browser/navigation.mjs';
import { applyStream, httpError, readResponse, transmitFile } from './browser/io.mjs';

const controllers = new Map();
const waiting = new Set();
const hooks = new Map();
const localActions = new Map();
const activity = new WeakMap();
const frame = new Set();
let flushPending = false, started = false;
let navigate;

const notify = (target, name, detail, bubbles = true) => target.dispatchEvent(new CustomEvent(name, { detail, bubbles, composed: bubbles }));
const keysFor = el => el.getAttribute?.('wire:id') ?? el.getAttribute?.('wire:key') ?? el.id ?? undefined;

function onEvent(target, name, callback) {
  target.addEventListener(name, callback);
  return () => target.removeEventListener(name, callback);
}
function fireHook(name, detail) {
  for (const cb of hooks.get(name) ?? []) {
    try { cb(detail); } catch (error) { notify(window, 'wire:error', { error, hook: name }); }
  }
}
function track(el, change) {
  if (!el) return;
  const n = (activity.get(el) ?? 0) + change;
  if (n > 0) activity.set(el, n); else activity.delete(el);
  el.toggleAttribute('data-loading', n > 0);
}

function ensureAssets(assets) {
  for (const [kind, tag, key] of [['styles', 'link', 'href'], ['scripts', 'script', 'src']]) {
    for (const path of assets?.[kind] ?? []) {
      const url = new URL(path, location.href);
      if (url.origin !== location.origin || [...document.head.querySelectorAll(`${tag}[${key}]`)].some(el => el[key] === url.href)) continue;
      const el = document.createElement(tag);
      if (tag === 'link') el.rel = 'stylesheet'; else el.type = 'module';
      el[key] = url.href;
      el.setAttribute('data-wire-asset', '');
      document.head.append(el);
    }
  }
}

function syncPortals(ctrl) {
  const live = new Set();
  for (const template of ctrl.el.querySelectorAll('template[wire\\:teleport]')) {
    if (owner(template) !== ctrl.el) continue;
    let destination;
    try { destination = document.querySelector(template.getAttribute('wire:teleport')); } catch { continue; }
    if (!destination || destination === document.head || destination.closest('[data-wire-teleport]')) continue;
    live.add(template);
    const markup = template.innerHTML;
    const old = ctrl.portals.get(template);
    if (old && old.markup === markup && old.el.parentNode === destination) continue;
    const next = document.createElement('div');
    next.setAttribute('data-wire-teleport', '');
    next.append(template.content.cloneNode(true));
    const el = old ? patchDom(old.el, next, ctrl) : next;
    el.wireOwner = ctrl;
    if (el.parentNode !== destination) Alpine.mutateDom(() => { destination.append(el); Alpine.initTree(el); });
    ctrl.portals.set(template, { el, markup });
    ctrl.teleports.add(el);
  }
  for (const [template, entry] of ctrl.portals) if (!live.has(template)) {
    Alpine.destroyTree(entry.el); entry.el.remove(); ctrl.teleports.delete(entry.el); ctrl.portals.delete(template);
  }
}

function syncLazy(ctrl) {
  const todo = new Map();
  if (ctrl.meta.lazy) todo.set(ctrl.el, [ctrl.meta.lazy, null]);
  for (const el of scoped(ctrl)) if (el.hasAttribute('data-wire-island-lazy')) {
    todo.set(el, [el.getAttribute('data-wire-island-lazy'), el.getAttribute('data-wire-island')]);
  }
  for (const [el, dispose] of ctrl.lazyBindings) if (!todo.has(el)) { dispose(); ctrl.lazyBindings.delete(el); }
  for (const [el, [mode, island]] of todo) if (!ctrl.lazyBindings.has(el)) {
    let cancelled = false;
    const load = () => {
      if (!cancelled && el.isConnected) ctrl.request({ method: island ? '$refresh' : '$load', args: [] }, { trigger: el, island }).catch(() => {});
    };
    let observer;
    if (mode === 'defer' || !window.IntersectionObserver) queueMicrotask(load);
    else {
      observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { observer.disconnect(); load(); } });
      observer.observe(el);
    }
    ctrl.lazyBindings.set(el, () => { cancelled = true; observer?.disconnect(); });
  }
}

function swapBody(next) {
  const keep = new Map([...document.body.querySelectorAll('[wire\\:persist]')].map(el => [el.getAttribute('wire:persist'), el]));
  Alpine.mutateDom(() => {
    for (const node of next.querySelectorAll('[wire\\:persist]')) {
      const name = node.getAttribute('wire:persist');
      const old = keep.get(name);
      if (name && old && !old.matches(ROOT) && !old.querySelector(ROOT)) { node.replaceWith(old); keep.delete(name); }
    }
    for (const el of document.body.children) Alpine.destroyTree(el);
    for (const attr of [...document.body.attributes]) if (!next.hasAttribute(attr.name)) document.body.removeAttribute(attr.name);
    for (const attr of next.attributes) document.body.setAttribute(attr.name, attr.value);
    document.body.replaceChildren(...next.childNodes);
    scan();
    for (const child of document.body.children) Alpine.initTree(child);
  });
}

class Controller {
  constructor(el) {
    this.el = el;
    this.id = el.getAttribute('wire:id');
    this.name = el.getAttribute('wire:name');
    this.snapshot = el.getAttribute('wire:snapshot');
    this.csrf = el.getAttribute('wire:csrf');
    this.endpoint = el.getAttribute('wire:endpoint');
    this.meta = decode(this.snapshot);
    this.server = this.meta.state;
    this.view = Alpine.reactive({ state: copy(this.server) });
    this.pending = new Map();
    this.bindings = new Map();
    this.initialized = new WeakSet();
    this.teleports = new Set();
    this.portals = new Map();
    this.lazyBindings = new Map();
    this.listening = new Map();
    this.uploads = new Map();
    this.jobs = [];
    this.active = new Set();
    this.busy = false;
    this.disposed = false;
    this.wire = this.api();
  }

  api(cleanup) {
    const methods = {
      $get: path => this.get(path),
      $set: (path, value, live = true) => { this.edit(path, value); return live ? this.request(null) : Promise.resolve(value); },
      $call: (method, ...args) => this.invokeMethod(method, args),
      $refresh: () => this.request({ method: '$refresh', args: [] }),
      $commit: () => this.request(null),
      $toggle: path => this.request({ method: '$toggle', args: [path] }),
      $dispatch: (event, detail = {}) => dispatch(event, detail, this.el),
      $dispatchSelf: (event, detail = {}) => dispatch(event, detail, this.el, { self: true }),
      $dispatchTo: (name, event, detail = {}) => dispatch(event, detail, this.el, { to: name }),
      $on: (event, callback) => onEvent(this.el, event, callback),
      $watch: (path, cb) => { const remove = Alpine.watch(() => this.get(path), cb); cleanup?.(remove); return remove; },
      $upload: (path, file, progress) => this.upload(path, [file], null, { progress }),
      $uploadMultiple: (path, files, progress) => this.upload(path, [...files], null, { multiple: true, progress }),
      $cancelUpload: path => this.cancelUpload(path),
      $removeUpload: (path, id) => {
        const value = this.get(path);
        this.edit(path, Array.isArray(value) ? value.filter(item => item !== id) : value === id ? null : value);
        return this.request(null);
      },
    };
    return new Proxy(methods, {
      get: (target, prop) => {
        if (typeof prop !== 'string' || ['then', '__proto__', 'prototype', 'constructor', 'toJSON'].includes(prop)) return;
        if (prop === '$entangle') return (path, live) => this.entangle(path, live, cleanup);
        if (prop === '$el') return this.el;
        if (prop === '$id') return this.id;
        if (prop === '$errors') return copy(this.meta.errors);
        if (prop === '$refs') return Object.fromEntries(scoped(this).filter(el => el.hasAttribute('wire:ref')).map(el => [el.getAttribute('wire:ref'), el]));
        if (prop === '$parent') return controllers.get(this.el.parentElement?.closest(ROOT)?.getAttribute('wire:id'))?.wire;
        if (prop === '$island') return island => new Proxy({}, { get: (_, method) => (...args) => this.request({ method, args }, { island }) });
        if (Object.hasOwn(target, prop)) return target[prop];
        const value = this.get(prop);
        if (value !== undefined) return value;
        return (...args) => this.invokeMethod(prop, args);
      },
      set: (_, prop, value) => { this.edit(prop, value); return true; },
    });
  }

  entangle(path, live, cleanup) {
    const factory = Alpine.interceptor((initial, getter, setter) => {
      const release = Alpine.entangle({ get: () => this.get(path), set: value => {
        this.edit(path, value);
        if (live) this.request(null).catch(() => {});
      } }, { get: getter, set: setter });
      cleanup?.(release);
      return initial;
    });
    const value = factory(copy(this.get(path)));
    if (!live) Object.defineProperty(value, 'live', { get: () => this.entangle(path, true, cleanup) });
    return value;
  }
  get(path) { return get(this.view.state, path); }
  edit(path, value, repaint = true) {
    const next = copy(value);
    if (equal(this.get(path), next)) return;
    set(this.view.state, path, next);
    const link = this.meta.model;
    if (link?.prop === path) {
      const parent = controllers.get(this.meta.parent);
      parent?.edit(link.path, next);
      if (link.live) parent?.request(null).catch(() => {});
    }
    this.pending.delete(path);
    if (!this.busy && equal(get(this.server, path), next)) { if (repaint) this.paint(); return; }
    this.pending.set(path, { value: next });
    if (repaint) this.paint();
  }
  paint() {
    for (const binding of this.bindings.values()) for (const paint of binding.paint) paint();
  }
  dirty() { return new Set([...this.pending].filter(([path, edit]) => !equal(get(this.server, path), edit.value)).map(([path]) => path)); }
  targets() { return new Set([...this.active].flatMap(act => [act.call?.method, act.options.island, ...act.paths].filter(Boolean))); }

  invoke(value, event, options = {}) {
    try {
      const { method, args } = parseAction(value, event);
      return this.invokeMethod(method, args, options);
    } catch (error) { this.fail(error); return Promise.reject(error); }
  }
  invokeMethod(method, args, options = {}) {
    if (method === '$dispatch' || method === '$dispatchSelf') {
      dispatch(args[0], args[1], this.el, { self: method === '$dispatchSelf' }); return Promise.resolve();
    }
    if (method === '$dispatchTo') { dispatch(args[1], args[2], this.el, { to: args[0] }); return Promise.resolve(); }
    if (method.startsWith('$parent.')) {
      const parent = controllers.get(this.el.parentElement?.closest(ROOT)?.getAttribute('wire:id'));
      return parent ? parent.invokeMethod(method.slice(8), args, options) : Promise.reject(new Error('No parent component'));
    }
    const fn = localActions.get(this.name)?.[method];
    if (typeof fn === 'function' && Object.hasOwn(localActions.get(this.name), method)) return Promise.resolve().then(() => fn(this.wire, ...args));
    if (this.meta.asyncActions?.includes(method)) return this.requestDetached({ method, args }, options);
    if (options.async) {
      const error = new Error(`${method} is not registered as an async action`); this.fail(error); return Promise.reject(error);
    }
    return this.request({ method, args }, options);
  }
  requestDetached(call, options) {
    if (this.disposed || [...this.active].filter(job => job.detached).length >= 8) return Promise.reject(new Error('Too many async requests'));
    return new Promise((resolve, reject) => {
      const job = { call, options, resolve, reject, paths: [], detached: true };
      track(options.trigger, 1); this.active.add(job); this.paint();
      void sendBatch([{ ctrl: this, detached: true, jobs: [job], packet: { snapshot: this.snapshot, async: true, calls: [call] } }]);
    });
  }
  request(call, options = {}) {
    if (this.disposed) return Promise.reject(new Error('Component was removed'));
    return new Promise((resolve, reject) => {
      const job = { call, options, resolve, reject, paths: [...this.pending.keys()] };
      track(options.trigger, 1);
      this.active.add(job);
      this.paint();
      this.jobs.push(job);
      waiting.add(this);
      schedule();
    });
  }
  take() {
    this.busy = true;
    const target = this.jobs[0]?.options.island ?? null;
    const firstDifferent = this.jobs.findIndex(job => (job.options.island ?? null) !== target);
    const jobs = this.jobs.splice(0, firstDifferent > 0 ? Math.min(firstDifferent, 25) : 25);
    if (!this.jobs.length) waiting.delete(this);
    const edits = new Map(this.pending);
    const calls = jobs.filter(job => job.call).map(job => job.call);
    const entry = { ctrl: this, jobs, edits, scroll: jobs.some(job => job.options.preserveScroll) ? [scrollX, scrollY] : null,
      packet: { snapshot: this.snapshot, updates: [...edits].map(([path, e]) => [path, e.value]), calls } };
    if (Object.keys(this.meta.children ?? {}).length) entry.packet.children = [...controllers.values()]
      .filter(child => child !== this && ancestor(this, child)).slice(0, 64).map(child => child.snapshot);
    const island = jobs[0]?.options.island;
    if (island && jobs.every(job => job.options.island === island)) entry.packet.island = island;
    if (jobs.every(job => job.options.renderless)) entry.packet.renderless = true;
    return entry;
  }
  apply(result, edits) {
    for (const [path, sent] of edits) if (this.pending.get(path) === sent) this.pending.delete(path);
    this.accept(result.snapshot);
    const active = document.activeElement;
    const selection = active && this.el.contains(active) && active.selectionStart != null ? [active.selectionStart, active.selectionEnd, active.selectionDirection] : null;
    if (result.html) this.el = morph(this.el, result.html, this);
    if (result.effects?.island) {
      const { name, html } = result.effects.island;
      const old = scoped(this).find(el => el.getAttribute('data-wire-island') === name);
      const next = document.createRange().createContextualFragment(html).firstElementChild;
      if (old && next?.getAttribute('data-wire-island') === name) patchDom(old, next, this);
    }
    this.el.setAttribute('wire:snapshot', result.snapshot);
    scan();
    if (selection && active === document.activeElement && active.isConnected) active.setSelectionRange(...selection);
    applyEffects(this, result.effects);
  }
  accept(token) {
    this.meta = decode(token);
    this.snapshot = token;
    this.server = this.meta.state;
    this.view.state = copy(this.server);
    for (const [path, pending] of this.pending) {
      try { set(this.view.state, path, pending.value); } catch { this.pending.delete(path); }
    }
  }
  sync() {
    ensureAssets(this.meta.assets);
    syncPortals(this);
    updateBindings(this);
    for (const el of scoped(this)) {
      const name = el.getAttribute('wire:transition');
      if (name && /^[a-zA-Z][\w-]{0,60}$/.test(name)) el.style.viewTransitionName = `wire-${this.id}-${name}`;
    }
    for (const [event, listener] of this.listening) if (!this.meta.listeners?.includes(event) || listener.el !== this.el) {
      listener.dispose(); this.listening.delete(event);
    }
    for (const event of this.meta.listeners ?? []) if (!this.listening.has(event)) {
      const seen = new WeakSet();
      const visit = ev => {
        if (seen.has(ev) || !(ev instanceof CustomEvent)) return;
        seen.add(ev); this.request({ method: '$event', args: [event, ev.detail ?? {}] }).catch(() => {});
      };
      const offWindow = onEvent(window, event, visit), offElement = onEvent(this.el, event, visit);
      this.listening.set(event, { el: this.el, dispose: () => { offWindow(); offElement(); } });
    }
    syncLazy(this);
  }
  cancelUpload(path) {
    const current = this.uploads.get(path);
    if (current) { current.cancelled = true; for (const xhr of current.requests) xhr.abort(); }
  }
  async upload(path, files, trigger, { multiple = false, progress } = {}) {
    if (!files.length || files.length > 12) throw new Error('Choose between 1 and 12 files');
    this.cancelUpload(path);
    const job = { options: { trigger }, paths: [path], requests: new Set() };
    this.uploads.set(path, job);
    this.active.add(job); track(trigger, 1); this.paint();
    const target = trigger ?? this.el;
    notify(target, 'livewire-upload-start', { path });
    try {
      const uploaded = [];
      for (const [index, file] of files.entries()) {
        uploaded.push(await transmitFile(this, path, file, percent => {
          const value = Math.round((index * 100 + percent) / files.length);
          progress?.(value); notify(target, 'livewire-upload-progress', { path, progress: value });
        }, job));
        if (job.cancelled || this.disposed) throw new DOMException('Cancelled', 'AbortError');
      }
      this.edit(path, multiple ? uploaded.map(file => file.id) : uploaded[0].id);
      await this.request(null, { trigger });
      notify(target, 'livewire-upload-finish', { path, files: uploaded });
      return multiple ? uploaded : uploaded[0];
    } catch (error) {
      notify(target, error.name === 'AbortError' ? 'livewire-upload-cancel' : 'livewire-upload-error', { path, error });
      if (error.name !== 'AbortError') this.fail(error);
      throw error;
    } finally {
      if (this.uploads.get(path) === job) this.uploads.delete(path);
      this.active.delete(job); track(trigger, -1); this.paint();
    }
  }
  fail(error) { notify(this.el.isConnected ? this.el : window, 'wire:error', { error, component: this.wire }); }
  dispose() {
    this.disposed = true;
    waiting.delete(this);
    for (const binding of this.bindings.values()) binding.dispose();
    this.bindings.clear();
    for (const job of this.jobs.splice(0)) { track(job.options.trigger, -1); job.reject(new Error('Component was removed')); }
    for (const el of this.teleports) el.remove();
    this.teleports.clear();
    for (const path of this.uploads.keys()) this.cancelUpload(path);
    for (const dispose of this.lazyBindings.values()) dispose();
    for (const listener of this.listening.values()) listener.dispose();
    fireHook('component.removed', { component: this.wire });
  }
}

function morph(from, text, ctrl) {
  const fragment = document.createRange().createContextualFragment(text);
  const to = fragment.firstElementChild;
  if (!to || to.getAttribute('wire:id') !== ctrl.id) throw new Error('Unexpected component HTML');
  return patchDom(from, to, ctrl);
}

function patchDom(from, to, ctrl) {
  for (const placeholder of to.querySelectorAll('template[data-wire-keep]')) {
    const existing = controllers.get(placeholder.getAttribute('data-wire-keep'))?.el;
    if (existing && from.contains(existing)) placeholder.replaceWith(existing.cloneNode(true));
    else placeholder.remove();
  }
  const newNodes = [];
  const handles = {
    getNodeKey: keysFor,
    onBeforeElUpdated(old, next) {
      if (old !== from && old.hasAttribute('wire:id') && old.getAttribute('wire:id') === next.getAttribute('wire:id') &&
          old.getAttribute('wire:snapshot') === next.getAttribute('wire:snapshot')) return false;
      if (old.hasAttribute('wire:ignore') || old.hasAttribute('data-wire-leaving')) return false;
      if (old.hasAttribute('wire:ignore.self')) {
        for (const attr of [...next.attributes]) if (!old.hasAttribute(attr.name)) next.removeAttribute(attr.name);
        for (const attr of old.attributes) next.setAttribute(attr.name, attr.value);
      }
      if (old.hasAttribute('wire:replace')) {
        for (const child of old.children) Alpine.destroyTree(child);
        old.replaceChildren(...next.cloneNode(true).childNodes);
        newNodes.push(...old.children);
      }
      if (old.hasAttribute('wire:replace.self') && old !== from) {
        const replacement = next.cloneNode(true);
        Alpine.destroyTree(old); old.replaceWith(replacement); newNodes.push(replacement); return false;
      }
      if (activity.has(old)) next.setAttribute('data-loading', '');
      const event = { el: old, toEl: next, component: ctrl.wire, skip: false };
      fireHook('morph.updating', event);
      return !event.skip;
    },
    onBeforeNodeDiscarded(node) {
      if (node instanceof Element && node.hasAttribute('wire:transition') && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        if (!node.hasAttribute('data-wire-leaving')) {
          node.setAttribute('data-wire-leaving', ''); node.inert = true;
          const gone = () => { Alpine.destroyTree(node); node.remove(); };
          node.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, fill: 'forwards' }).finished.then(gone, gone);
        }
        return false;
      }
      if (node instanceof Element) Alpine.destroyTree(node);
      return true;
    },
    onNodeAdded(node) {
      if (!(node instanceof Element)) return;
      newNodes.push(node);
      if (node.hasAttribute('wire:transition') && !matchMedia('(prefers-reduced-motion: reduce)').matches) node.animate([{ opacity: 0 }, { opacity: 1 }], 150);
    },
    onElUpdated(el) { fireHook('morph.updated', { el, component: ctrl.wire }); },
  };
  let root;
  Alpine.mutateDom(() => {
    root = morphdom(from, to, handles);
    for (const el of newNodes) if (el.isConnected) Alpine.initTree(el);
  });
  return root;
}

function scan() {
  for (const [id, ctrl] of controllers) if (!ctrl.el.isConnected) { ctrl.dispose(); controllers.delete(id); }
  for (const el of document.querySelectorAll(ROOT)) {
    const id = el.getAttribute('wire:id');
    let ctrl = controllers.get(id);
    if (ctrl && ctrl.el !== el && el.isConnected) {
      ctrl.dispose(); controllers.delete(id); ctrl = null;
    }
    if (!ctrl) {
      try {
        ctrl = new Controller(el);
        controllers.set(id, ctrl);
        fireHook('component.init', { component: ctrl.wire, el });
      } catch (error) { notify(el, 'wire:error', { error }); continue; }
    }
    const token = el.getAttribute('wire:snapshot');
    if (token !== ctrl.snapshot) ctrl.accept(token);
    ctrl.sync();
  }
  highlight();
}

function schedule() {
  if (!flushPending) { flushPending = true; queueMicrotask(flush); }
}
function ancestor(parent, child) {
  if (parent.el.contains(child.el)) return true;
  let next = child.meta.parent;
  for (let depth = 0; next && depth < 13; depth++) {
    if (next === parent.id) return true;
    next = controllers.get(next)?.meta.parent;
  }
  return false;
}
function related(a, b) { return ancestor(a, b) || ancestor(b, a); }
function flush() {
  flushPending = false;
  const batches = new Map();
  for (const ctrl of [...waiting]) {
    if (ctrl.disposed) { waiting.delete(ctrl); continue; }
    if (ctrl.busy || [...frame].some(other => related(ctrl, other))) continue;
    const key = ctrl.el.hasAttribute('wire:isolate') ? ctrl.id : `${ctrl.endpoint}\n${ctrl.csrf}`;
    const batch = batches.get(key) ?? [];
    if (batch.length >= 32) continue;
    batch.push(ctrl.take());
    frame.add(ctrl);
    batches.set(key, batch);
  }
  for (const batch of batches.values()) void sendBatch(batch);
}

async function sendBatch(batch) {
  const { endpoint, csrf } = batch[0].ctrl;
  const packets = { components: batch.map(entry => entry.packet) };
  try {
    fireHook('request', { url: `${endpoint}/update`, payload: packets });
    const response = await fetch(`${endpoint}/update`, { method: 'POST', credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-wire-csrf': csrf, accept: 'application/x-ndjson' }, body: JSON.stringify(packets) });
    const body = await readResponse(response, chunk => {
      const entry = batch.find(entry => entry.ctrl.id === chunk.id);
      if (entry && !entry.ctrl.disposed) applyStream(entry.ctrl, chunk);
    });
    const results = new Map(body.components.map(result => [result.id, result]));
    for (const entry of batch) {
      const { ctrl, edits, jobs, scroll, detached } = entry;
      try {
        const result = results.get(ctrl.id);
        if (!result || result.error) throw httpError(result?.error?.status ?? 500, result?.error?.message ?? 'Missing component response');
        if (!ctrl.disposed && ctrl.el.isConnected) {
          if (detached) applyEffects(ctrl, result.effects);
          else await commit(ctrl, result, edits);
          if (scroll) scrollTo(...scroll);
        }
        let index = 0;
        for (const job of jobs) {
          const at = job.call ? index++ : null;
          const errors = at === null ? null : result.actionErrors?.[at];
          if (errors) job.reject(Object.assign(httpError(422, 'Validation failed'), { errors }));
          else job.resolve(at === null ? undefined : result.returns[at]);
        }
        fireHook('commit', { component: ctrl.wire, result });
      } catch (error) { ctrl.fail(error); for (const job of jobs) job.reject(error); }
    }
  } catch (error) {
    for (const { ctrl, jobs } of batch) { ctrl.fail(error); for (const job of jobs) job.reject(error); }
  } finally {
    for (const { ctrl, jobs, detached } of batch) {
      for (const job of jobs) { ctrl.active.delete(job); track(job.options.trigger, -1); }
      if (!detached) { ctrl.busy = false; frame.delete(ctrl); }
      ctrl.paint();
    }
    if (waiting.size) schedule();
  }
}

async function commit(ctrl, result, edits) {
  const type = result.effects?.transition;
  if (!type || !result.html || !document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return ctrl.apply(result, edits);
  let done = false;
  const update = () => { done = true; if (!ctrl.disposed && ctrl.el.isConnected) ctrl.apply(result, edits); };
  try { await document.startViewTransition({ update, types: [type] }).updateCallbackDone; }
  catch (error) { if (!done) update(); else throw error; }
}

function applyEffects(ctrl, effects) {
  if (!effects) return;
  queryEffects(effects.url);
  for (const chunk of effects.streams ?? []) applyStream(ctrl, chunk);
  for (const item of effects.nested ?? []) {
    const child = controllers.get(item.id);
    if (child) applyEffects(child, item.effects);
  }
  for (const url of effects.downloads ?? []) {
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = ''; anchor.hidden = true;
    document.body.append(anchor); anchor.click(); anchor.remove();
  }
  for (const { event, detail, to, self } of effects?.events ?? []) dispatch(event, detail, ctrl.el, { to, self });
  if (effects.redirect) {
    if (effects.redirect.navigate) void navigate(effects.redirect.url);
    else location.assign(effects.redirect.url);
  }
}

function dispatch(event, detail = {}, source = window, { to, self = false } = {}) {
  if (typeof event !== 'string' || !/^[a-zA-Z][\w.:-]{0,95}$/.test(event)) throw new TypeError('Invalid event name');
  if (to) for (const ctrl of controllers.values()) { if (ctrl.name === to) notify(ctrl.el, event, detail, false); }
  else notify(source, event, detail, !self);
}

export const Livewire = {
  find: id => controllers.get(id)?.wire,
  first: () => controllers.values().next().value?.wire,
  getByName: name => [...controllers.values()].filter(ctrl => ctrl.name === name).map(ctrl => ctrl.wire),
  all: () => [...controllers.values()].map(ctrl => ctrl.wire),
  on: (name, callback) => onEvent(window, name, callback),
  dispatch, dispatchTo: (name, event, detail) => dispatch(event, detail, window, { to: name }),
  navigate: (path, options) => navigate(path, options),
  directive: registerDirective,
  javascript: (name, actions) => { localActions.set(name, { ...actions }); },
  hook(name, callback) {
    const list = hooks.get(name) ?? new Set();
    list.add(callback); hooks.set(name, list);
    return () => list.delete(callback);
  },
  start,
};

export function start() {
  if (started) return;
  started = true;
  notify(document, 'wire:init', { Livewire, Alpine });
  Alpine.magic('wire', (el, { cleanup }) => controllers.get(owner(el)?.getAttribute('wire:id'))?.api(cleanup));
  navigate = makeNavigation({ swap: swapBody });
  scan();
  Alpine.start();
  notify(document, 'wire:ready', { Livewire, Alpine });
}

export { Alpine };
window.Livewire = Livewire;
window.Alpine ??= Alpine;
if (!window.deferWireStart) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else queueMicrotask(start);
}
