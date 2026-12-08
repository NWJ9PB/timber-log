import { data, get, put, identifier, pathParts, pathsOverlap } from './protocol.mjs';
import { Form, validateState } from './validation.mjs';
import { html } from './html.mjs';

const records = new WeakMap();
export const internals = component => records.get(component);
export function attach(component, record) { records.set(component, record); }

export class Component {
  state = {};
  errors = {};

  get context() { return internals(this)?.context; }
  get props() { return internals(this)?.props ?? {}; }
  get id() { return internals(this)?.id; }
  get(path) { return get(this.state, path); }
  set(path, value) { put(this.state, path, value); return value; }
  error(path) { return this.errors[path]?.[0] ?? ''; }
  reset(...paths) {
    const { defaults, clone } = internals(this);
    if (!paths.length) this.state = clone(defaults);
    else for (const path of paths) this.set(path, clone(get(defaults, path)));
  }
  resetValidation(...paths) {
    if (!paths.length) this.errors = {};
    else for (const key of Object.keys(this.errors)) if (paths.some(path => pathsOverlap(pathParts(path, true), pathParts(key)))) delete this.errors[key];
  }
  addError(path, message) { pathParts(path); (this.errors[path] ??= []).push(String(message)); }
  validate(rules) { return validateState(this, { rules }); }
  validateOnly(path, rules) { return validateState(this, { rules, only: path }); }
  form(path) { pathParts(path); return new Form(this, path); }
  computed(name) {
    const { computed } = internals(this);
    const methods = this.constructor.computed ?? {};
    if (!Object.hasOwn(methods, name) || typeof methods[name] !== 'function') throw new TypeError(`Unknown computed property: ${name}`);
    if (!computed.has(name)) computed.set(name, methods[name].call(this));
    return computed.get(name);
  }
  forgetComputed(name) { internals(this).computed.delete(name); }
  setPage(page, key = 'page') {
    if (!Number.isSafeInteger(page)) throw new TypeError('Page number must be an integer');
    return this.set(key, Math.max(1, page));
  }
  nextPage(key = 'page') { return this.setPage(this.get(key) + 1, key); }
  previousPage(key = 'page') { return this.setPage(this.get(key) - 1, key); }
  resetPage(key = 'page') { return this.setPage(1, key); }
  paginate(list, { perPage = 15, pageName = 'page' } = {}) {
    if (!Array.isArray(list) || !Number.isSafeInteger(perPage) || perPage < 1) throw new TypeError('Invalid pagination arguments');
    const lastPage = Math.max(1, Math.ceil(list.length / perPage));
    const page = Math.max(1, Math.min(lastPage, Math.floor(Number(this.get(pageName))) || 1));
    return { items: list.slice((page - 1) * perPage, page * perPage), page, lastPage, total: list.length, perPage,
      hasPrevious: page > 1, hasNext: page < lastPage };
  }
  skipRender() { internals(this).skip = true; }
  child(name, props = {}, options = {}) { return internals(this).child(name, props, options); }
  island(name, options = {}) { return internals(this).island(name, options); }
  uploaded(path) { const r = internals(this); return r.transfers.check(r, path, this.get(path)); }
  download(name, bytes) { internals(this).downloads.push([name, bytes]); }
  transition(type = 'wire') {
    if (typeof type !== 'string' || !/^[a-zA-Z][\w-]{0,60}$/.test(type)) throw new TypeError('Invalid view transition type');
    internals(this).effects.transition = type;
  }
  skipTransition() { internals(this).effects.transition = false; }
  async stream(target, content, { replace = false } = {}) {
    if (!identifier(target)) throw new TypeError('Invalid stream target');
    const r = internals(this);
    const markup = String(html`${content}`);
    r.streamBytes += Buffer.byteLength(markup) + target.length + 80;
    if (r.streamBytes > 2 * 1024 * 1024) throw new Error('Component stream output is too large');
    const chunk = { type: 'stream', id: r.id, target, html: markup, replace: !!replace };
    if (r.context.stream) await r.context.stream(chunk);
    else (r.effects.streams ??= []).push(chunk);
  }

  dispatch(event, detail = {}, options = {}) {
    if (!identifier(event)) throw new TypeError('Invalid event name');
    const { to, self = false } = options;
    if (to != null && !identifier(to)) throw new TypeError('Invalid event target');
    internals(this).effects.events.push({ event, detail: data(detail), to: to ?? null, self: !!self });
  }

  redirect(url, { navigate = false } = {}) {
    const path = String(url);
    if (!path.startsWith('/') || path.startsWith('//') || /[\\\x00-\x20\x7f]/.test(path)) {
      throw new TypeError('Redirects must be same-origin paths');
    }
    internals(this).effects.redirect = { url: path, navigate: !!navigate };
  }

  render() { throw new Error('Implement render() on your component'); }
}

export function defineComponent({ state = {}, ...options }) {
  class Defined extends Component {
    constructor() { super(); this.state = typeof state === 'function' ? state() : structuredClone(state); }
  }
  const features = ['models', 'actions', 'listeners', 'locked', 'rules', 'messages', 'validateOnUpdate', 'computed', 'url',
    'session', 'reactive', 'modelable', 'lazy', 'isolate', 'islands', 'uploads', 'assets', 'styles', 'title', 'layout'];
  const methods = {};
  for (const [key, value] of Object.entries(options)) {
    if (features.includes(key)) Object.defineProperty(Defined, key, { value });
    else methods[key] = value;
  }
  for (const [name, method] of Object.entries(methods)) {
    if (!identifier(name) || name === 'prototype' || typeof method !== 'function') throw new TypeError(`Invalid component method: ${name}`);
    Object.defineProperty(Defined.prototype, name, { value: method });
  }
  return Defined;
}
