export const ROOT = '[wire\\:id]';
const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const segment = /^(?:[a-zA-Z_][\w-]*|0|[1-9]\d{0,5})$/;

export function decode(token) {
  const body = token.split('.')[0].replaceAll('-', '+').replaceAll('_', '/');
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(body), c => c.charCodeAt(0))));
}
export const copy = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
export const equal = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

export function get(object, path) {
  if (typeof path !== 'string') return undefined;
  for (const part of path.split('.')) {
    if (!segment.test(part) || forbidden.has(part) || object == null || !Object.hasOwn(object, part)) return undefined;
    object = object[part];
  }
  return object;
}
export function set(object, path, value) {
  const at = path.lastIndexOf('.');
  const parent = at === -1 ? object : get(object, path.slice(0, at));
  const key = path.slice(at + 1);
  if (!segment.test(key) || forbidden.has(key) || !parent || typeof parent !== 'object' || !Object.hasOwn(parent, key)) {
    throw new TypeError(`Unknown property: ${path}`);
  }
  parent[key] = value;
}

export const directive = name => {
  const [head, ...mods] = name.slice(5).split('.');
  const [kind, ...tail] = head.split(':');
  return { kind, arg: tail.join(':'), mods };
};
export const wireAttributes = el => [...el.attributes].filter(a => a.name.startsWith('wire:'));
export const findDirective = (el, kind) => wireAttributes(el).find(a => directive(a.name).kind === kind);
export const owner = el => {
  const root = el?.closest?.(ROOT), portal = el?.closest?.('[data-wire-teleport]');
  return portal?.wireOwner && (!root || !portal.contains(root)) ? portal.wireOwner.el : root;
};
export const scoped = ctrl => [ctrl.el, ...ctrl.el.querySelectorAll('*'),
  ...[...ctrl.teleports ?? []].flatMap(el => [el, ...el.querySelectorAll('*')])].filter(el => owner(el) === ctrl.el);

export function parseAction(expression, event) {
  const match = /^\s*((?:\$parent\.)?\$?[a-zA-Z_][\w-]*)(?:\(([\s\S]*)\))?\s*$/.exec(expression || '$refresh');
  if (!match || match[1].split('.').some(part => forbidden.has(part))) throw new SyntaxError('Expected an action name with JSON arguments');
  const [, method, args = ''] = match;
  const serialized = args.replace(/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\$event(?:\.(?:target\.(?:value|checked)|detail))?/g, word => {
    if (word.startsWith('"')) return word;
    if (word.startsWith("'")) return JSON.stringify(word.slice(1, -1).replace(/\\(['\\nrt])/g, (_, ch) => ({ n: '\n', r: '\r', t: '\t' })[ch] ?? ch));
    const map = { '$event': event?.detail, '$event.detail': event?.detail,
      '$event.target.value': event?.target?.value, '$event.target.checked': event?.target?.checked };
    return JSON.stringify(map[word] ?? null);
  });
  return { method, args: JSON.parse(`[${serialized}]`) };
}

export function duration(mods, name, fallback) {
  const index = mods.indexOf(name);
  const amount = index < 0 ? undefined : mods[index + 1];
  if (!amount || !/^\d+(?:ms|s)?$/.test(amount)) return fallback;
  return Math.min(600_000, parseInt(amount, 10) * (amount.endsWith('s') && !amount.endsWith('ms') ? 1000 : 1));
}

export function readControl(el, current, mods) {
  const cast = value => {
    if (typeof value !== 'string') return value;
    if (mods.includes('trim')) value = value.trim();
    if (mods.includes('number')) return value === '' ? null : Number.isFinite(Number(value)) ? Number(value) : value;
    if (mods.includes('boolean')) return ['true', '1', 'on', 'yes'].includes(value.toLowerCase());
    return value;
  };
  if (el.type === 'checkbox') {
    if (!Array.isArray(current)) return el.checked;
    const value = cast(el.value);
    return el.checked ? [...new Set([...current, value])] : current.filter(item => item !== value);
  }
  if (el.multiple && el.tagName === 'SELECT') return [...el.selectedOptions].map(o => cast(o.value));
  if (el.type === 'radio' && !el.checked) return current;
  return cast(el.isContentEditable ? el.textContent : el.value);
}

export function writeControl(el, value) {
  if (el.type === 'file') return;
  if (el.type === 'checkbox') { el.checked = Array.isArray(value) ? value.some(item => String(item) === el.value) : !!value; return; }
  if (el.type === 'radio') { el.checked = value != null && String(value) === el.value; return; }
  if (el.multiple && el.tagName === 'SELECT') {
    for (const option of el.options) option.selected = Array.isArray(value) && value.some(item => String(item) === option.value);
    return;
  }
  if (el.isContentEditable) { if (el.textContent !== String(value ?? '')) el.textContent = String(value ?? ''); return; }
  if ('value' in el && el.value !== String(value ?? '')) el.value = value ?? '';
}

export function expression(ctrl, text) {
  const negated = text.startsWith('!');
  const value = ctrl.get(negated ? text.slice(1).trim() : text);
  return negated ? !value : value;
}
