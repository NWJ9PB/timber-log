import { get, isRecord, pathParts, pathsOverlap } from './protocol.mjs';

export class ValidationError extends Error {
  constructor(errors) { super('Validation failed'); this.errors = errors; }
}
const empty = value => value == null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length);
const length = value => typeof value === 'number' ? value : typeof value === 'string' || Array.isArray(value) ? value.length : undefined;

const ruleset = {
  required: (v, _, p) => empty(v) && `${p} is required.`,
  string: (v, _, p) => typeof v !== 'string' && `${p} must be a string.`,
  boolean: (v, _, p) => typeof v !== 'boolean' && `${p} must be true or false.`,
  number: (v, _, p) => !Number.isFinite(v) && `${p} must be a number.`,
  integer: (v, _, p) => !Number.isSafeInteger(v) && `${p} must be an integer.`,
  array: (v, _, p) => !Array.isArray(v) && `${p} must be an array.`,
  object: (v, _, p) => !isRecord(v) && `${p} must be an object.`,
  email: (v, _, p) => (typeof v !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) && `${p} must be an email address.`,
  url: (v, _, p) => (typeof v !== 'string' || !URL.canParse(v) || !['http:', 'https:'].includes(new URL(v).protocol)) && `${p} must be an HTTP(S) URL.`,
  date: (v, _, p) => (typeof v !== 'string' && !(v instanceof Date) || !Number.isFinite(Date.parse(v))) && `${p} must be a date.`,
  min: (v, [n], p) => !(length(v) >= Number(n)) && `${p} must be at least ${n}.`,
  max: (v, [n], p) => !(length(v) <= Number(n)) && `${p} must be at most ${n}.`,
  size: (v, [n], p) => length(v) !== Number(n) && `${p} must have size ${n}.`,
  between: (v, [a, b], p) => !(length(v) >= Number(a) && length(v) <= Number(b)) && `${p} must be between ${a} and ${b}.`,
  in: (v, values, p) => !values.includes(String(v)) && `${p} is not an allowed value.`,
  notIn: (v, values, p) => values.includes(String(v)) && `${p} is not an allowed value.`,
  same: (v, [field], p, state) => v !== get(state, field) && `${p} must match ${field}.`,
  different: (v, [field], p, state) => v === get(state, field) && `${p} must differ from ${field}.`,
  confirmed: (v, [field], p, state) => v !== get(state, field || `${p}_confirmation`) && `${p} confirmation does not match.`,
};

function expand(state, parts) {
  let matches = [[]];
  for (const part of parts) {
    matches = matches.flatMap(prefix => {
      if (part !== '*') return [[...prefix, part]];
      const current = get(state, prefix);
      if (!Array.isArray(current) && !isRecord(current)) return [];
      return Object.keys(current).filter(key => { try { return pathParts(key).length === 1; } catch { return false; } }).map(key => [...prefix, key]);
    });
  }
  return matches;
}

export async function validateState(component, { rules, only, scope = null, throwOnFailure = true } = {}) {
  const Type = component.constructor;
  const definition = Type.rules;
  const fields = rules ?? (typeof definition === 'function' ? await definition.call(component, component.context) : definition) ?? {};
  const prefix = scope != null ? pathParts(scope) : only != null ? pathParts(only) : null;
  const errors = {};
  for (const [path, spec] of Object.entries(fields)) {
    const pattern = pathParts(path, true);
    if (prefix && !pathsOverlap(pattern, prefix)) continue;
    const checks = typeof spec === 'string' ? spec.split('|') : [spec].flat();
    for (const parts of expand(component.state, pattern)) {
      if (prefix && !pathsOverlap(parts, prefix)) continue;
      const key = parts.join('.');
      const value = get(component.state, parts);
      delete component.errors[key];
      if ((value === null && checks.includes('nullable')) || (value === undefined && checks.includes('sometimes'))) continue;
      for (const check of checks) {
        if (check === 'nullable' || check === 'sometimes') continue;
        let message, name;
        if (typeof check === 'function') {
          name = 'custom';
          const result = await check.call(component, value, { path: key, state: component.state, context: component.context });
          message = result === false ? `${key} is invalid.` : typeof result === 'string' ? result : null;
        } else if (check instanceof RegExp) {
          name = 'regex';
          message = !new RegExp(check.source, check.flags).test(String(value ?? '')) && `${key} has an invalid format.`;
        } else if (typeof check === 'string') {
          const [rule, ...arg] = check.split(':');
          name = rule;
          if ((rule === 'file' || rule === 'image') && typeof component.uploaded === 'function') {
            const files = await component.uploaded(key);
            const list = Array.isArray(files) ? files : [files];
            message = (!list.length || list.some(file => !file || (rule === 'image' && !file.image))) && `${key} must be ${rule === 'file' ? 'a file' : 'an image'}.`;
          } else {
            if (!Object.hasOwn(ruleset, rule)) throw new TypeError(`Unknown validation rule: ${rule}`);
            message = ruleset[rule](value, arg.join(':').split(','), key, component.state);
          }
        } else throw new TypeError(`Invalid validation rule for ${key}`);
        if (message) {
          errors[key] = [Type.messages?.[`${key}.${name}`] ?? Type.messages?.[`${path}.${name}`] ?? message];
          break;
        }
      }
    }
  }
  Object.assign(component.errors, errors);
  if (Object.keys(errors).length && throwOnFailure) throw new ValidationError(errors);
  return !Object.keys(errors).length;
}

export class Form {
  constructor(component, path) { this.component = component; this.path = path; }
  get values() { return this.component.get(this.path); }
  get(field) { return this.component.get(`${this.path}.${field}`); }
  set(field, value) { return this.component.set(`${this.path}.${field}`, value); }
  error(field) { return this.component.error(`${this.path}.${field}`); }
  reset() { this.component.reset(this.path); this.component.resetValidation(this.path); }
  validate(rules) { return validateState(this.component, { scope: this.path, rules }); }
  validateOnly(field) { return validateState(this.component, { only: `${this.path}.${field}` }); }
}
