import { Component, HttpError } from '../../packages/wire-node/src/index.mjs';
import { isBrandingPath } from './BrandingAssets.mjs';

const slug = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const literals = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/;
const parameter = /^:[A-Za-z][A-Za-z0-9_-]*$/;
const accessKinds = new Set(['public', 'guest', 'signed-in', 'unverified', 'verified', 'admin']);
const platformAssets = new Set(['/wire-mark.svg', '/starter.css', '/admin.css', '/branding-controls.mjs', '/shell.css', '/starter-ui.mjs']);
export const isPlatformPath = path => path === '/_wire' || path.startsWith('/_wire/') || platformAssets.has(path) || isBrandingPath(path);
const list = value => Object.freeze([...value ?? []]);
const isAdminPath = path => path === '/admin' || path.startsWith('/admin/');

function routeParts(path) {
  if (path === '/') return [];
  if (typeof path !== 'string' || !path.startsWith('/') || isPlatformPath(path)) throw new Error(`Invalid module route ${path}`);
  const parts = path.slice(1).split('/');
  if (parts.some(part => !literals.test(part) && !parameter.test(part)) || new Set(parts.filter(part => part.startsWith(':'))).size !== parts.filter(part => part.startsWith(':')).length) {
    throw new Error(`Invalid module route ${path}`);
  }
  return parts;
}

function compile(route, owner) {
  const parts = routeParts(route.path);
  if (!accessKinds.has(route.access)) throw new Error(`Missing access policy on ${route.path}`);
  if ((owner.area === 'admin' || isAdminPath(route.path)) && route.access !== 'admin') {
    throw new Error(`Route ${route.path} requires administrator access`);
  }
  const pattern = parts.length ? '/' + parts.map(part => part.startsWith(':') ? '[^/]+' : part.replaceAll('.', '\\.')).join('/') : '/';
  const matcher = new RegExp(`^${pattern}$`);
  return { ...route, moduleId: owner.id, parts: Object.freeze(parts), score: parts.filter(part => !part.startsWith(':')).length, matches: path => matcher.test(path) };
}

function configure(input) {
  if (!input || typeof input.id !== 'string' || input.id.length > 64 || !slug.test(input.id) ||
      typeof input.title !== 'string' || !input.title.trim() || !['foundation', 'workspace', 'admin'].includes(input.area)) {
    throw new Error('Invalid module definition');
  }
  const owner = {
    id: input.id, title: input.title, area: input.area, version: String(input.version ?? '1.0.0'),
    description: String(input.description ?? ''), required: input.required === true, defaultEnabled: input.defaultEnabled !== false,
    dependsOn: list(input.dependsOn), pages: [], native: [], navigation: [],
  };
  if (owner.required && !owner.defaultEnabled) throw new Error(`Required module ${owner.id} must be enabled by default`);
  owner.pages = list((input.pages ?? []).map(route => {
    if (!slug.test(route.name ?? '') || !(route.component?.prototype instanceof Component) || typeof route.title !== 'string') {
      throw new Error(`Invalid component page ${route.path}`);
    }
    return Object.freeze(compile({ ...route, methods: Object.freeze(['GET']) }, owner));
  }));
  owner.native = list((input.native ?? []).map(route => {
    const methods = list(new Set(route.methods ?? []));
    if (!methods.length || methods.some(method => !['GET', 'POST'].includes(method)) || typeof route.handle !== 'function') {
      throw new Error(`Invalid native module route ${route.path}`);
    }
    return Object.freeze(compile({ ...route, methods }, owner));
  }));
  owner.navigation = list((input.navigation ?? []).map(link => {
    const route = [...owner.pages, ...owner.native].find(route => route.path === link.path && route.methods.includes('GET'));
    if (!route || route.parts.some(part => part.startsWith(':')) || typeof link.label !== 'string' || !link.label.trim() ||
        owner.area === 'foundation' || (owner.area === 'workspace' && !['public', 'signed-in', 'verified'].includes(route.access))) {
      throw new Error(`Navigation link ${link.path} must use a page in its own module and area`);
    }
    return Object.freeze({ path: link.path, label: link.label, icon: link.icon ?? 'grid', match: link.match === 'prefix' ? 'prefix' : 'exact',
      navigate: link.navigate === true || owner.pages.includes(route), moduleId: owner.id });
  }));
  return Object.freeze(owner);
}

function overlapping(a, b) {
  return a.parts.length === b.parts.length && a.parts.every((part, i) => part === b.parts[i] || part.startsWith(':') || b.parts[i].startsWith(':'));
}

export function createModuleRegistry(declarations) {
  const ordered = declarations.map(configure);
  const byId = new Map(ordered.map(module => [module.id, module]));
  if (byId.size !== ordered.length) throw new Error('Duplicate module ID');
  const sorted = [], open = new Set(), done = new Set();
  function visit(module) {
    if (done.has(module.id)) return;
    if (open.has(module.id)) throw new Error(`Module dependency cycle at ${module.id}`);
    open.add(module.id);
    for (const id of module.dependsOn) {
      const dependency = byId.get(id);
      if (!dependency) throw new Error(`Unknown dependency ${id} of ${module.id}`);
      visit(dependency);
      if (module.required && !dependency.required) throw new Error(`Required module ${module.id} cannot depend on optional module ${id}`);
    }
    open.delete(module.id);
    done.add(module.id);
    sorted.push(module);
  }
  ordered.forEach(visit);
  const rank = (a, b) => b.score - a.score;
  const pages = Object.freeze(ordered.flatMap(module => module.pages).sort(rank));
  const native = Object.freeze(ordered.flatMap(module => module.native).sort(rank));
  if (new Set(pages.map(route => route.name)).size !== pages.length) throw new Error('Duplicate module component name');
  const all = [...pages, ...native].sort(rank);
  for (const [i, route] of all.entries()) for (const other of all.slice(i + 1)) {
    if (!route.methods.some(method => other.methods.includes(method)) || !overlapping(route, other)) continue;
    if (route.score === other.score) throw new Error(`Duplicate route or ambiguous patterns: ${route.path}, ${other.path}`);
  }

  function view(flags = []) {
    const overrides = new Map(flags.map(row => [row.id, Boolean(row.enabled)]));
    const state = new Map();
    for (const item of sorted) {
      const desired = item.required || (overrides.get(item.id) ?? item.defaultEnabled);
      const missing = item.dependsOn.filter(id => !state.get(id)?.enabled);
      state.set(item.id, Object.freeze({ id: item.id, title: item.title, version: item.version, description: item.description, area: item.area,
        required: item.required, desired, enabled: desired && !missing.length, status: !desired ? 'disabled' : missing.length ? 'blocked' : 'enabled',
        dependsOn: Object.freeze(item.dependsOn.map(id => byId.get(id).title)), missing: Object.freeze(missing.map(id => byId.get(id).title)),
        routes: item.pages.length + item.native.length }));
    }
    const isEnabled = id => state.get(id)?.enabled === true;
    return Object.freeze({ rows: Object.freeze(ordered.map(item => state.get(item.id))), row: id => state.get(id), isEnabled,
      navigation: area => ordered.filter(item => item.area === area && isEnabled(item.id)).flatMap(item => item.navigation) });
  }

  function planChange(flags, id, enabled) {
    const definition = byId.get(id);
    if (!definition) throw new HttpError(404, 'Module is not installed');
    if (typeof enabled !== 'boolean') throw new HttpError(422, 'Module switches require an explicit enabled state');
    if (definition.required && !enabled) throw new HttpError(422, `${definition.title} is a required module`);
    const before = view(flags);
    const after = view([...flags.filter(row => row.id !== id), { id, enabled }]);
    const updated = after.row(id);
    if (enabled && !updated.enabled) throw new HttpError(409, `Enable ${updated.missing.join(', ')} before enabling ${updated.title}.`);
    const affected = before.rows.filter(item => item.id !== id && item.enabled && !after.isEnabled(item.id));
    if (!enabled && affected.length) throw new HttpError(409, `Disable ${affected.map(item => item.title).join(', ')} before disabling ${definition.title}.`);
    return { ...updated, changed: before.row(id).desired !== enabled };
  }

  return Object.freeze({ pages, view, planChange,
    matchPage: path => pages.find(route => route.matches(path)),
    matchRequest(path, method) {
      const verb = method === 'HEAD' ? 'GET' : method;
      return all.find(route => route.methods.includes(verb) && route.matches(path));
    },
  });
}
