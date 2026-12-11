import { createModuleRegistry } from './ModuleRegistry.mjs';
import { validPackageId } from '../../modules/install-list.mjs';

const versionNumber = /^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?(?:\+[A-Za-z0-9.-]+)?$/;
const stages = ['configuration', 'models', 'accountServices', 'integrations', 'providers'];
const shellPaths = new Set(['/admin.css', '/branding-controls.mjs']);
const record = value => value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const synchronous = factory => typeof factory === 'function' && factory.constructor.name === 'Function';

function entries(value, label) {
  if (value === undefined) return [];
  if (!record(value)) throw new TypeError(`Invalid module ${label}`);
  return Object.entries(value);
}

export function addModuleFields(host, fields, stage) {
  for (const key of Object.keys(fields)) if (key in host) throw new Error(`Module ${stage} cannot replace host field ${key}`);
  return { ...host, ...fields };
}

function buildValue(factory, input, label) {
  const value = factory(input);
  if (typeof value?.then === 'function') throw new TypeError(`Module ${label} must be synchronous`);
  return value;
}

function startRuntime(hooks, input, baseServices) {
  let services = baseServices, context = {}, closed = false, drained = false;
  const cleanup = [];
  function run(name) {
    for (const item of [...cleanup].reverse()) {
      try { item[name]?.(); } catch (error) {
        try { input.report?.(error); } catch { /* Cleanup must continue. */ }
      }
    }
  }
  function closeSockets() {
    if (drained) return;
    drained = true;
    run('closeSockets');
  }
  function close() {
    if (closed) return;
    closed = true;
    closeSockets();
    run('close');
  }
  try {
    for (const [id, hook] of hooks) {
      const result = buildValue(hook, input, `runtime of ${id}`);
      if (!record(result)) throw new TypeError(`Invalid module runtime for ${id}`);
      const callbacks = {};
      for (const name of ['closeSockets', 'close']) if (synchronous(result[name])) callbacks[name] = result[name].bind(result);
      cleanup.push(callbacks);
      if (['closeSockets', 'close'].some(name => result[name] != null && !callbacks[name])) throw new TypeError(`Invalid module runtime for ${id}`);
      services = addModuleFields(services, Object.fromEntries(entries(result.services, `services for ${id}`)), 'services');
      context = addModuleFields(context, Object.fromEntries(entries(result.context, `request context for ${id}`)), 'request context');
    }
  } catch (error) { close(); throw error; }
  return Object.freeze({ services: Object.freeze(services), context: Object.freeze(context), closeSockets, close });
}

export function createModuleCatalog(installed) {
  if (!Array.isArray(installed)) throw new TypeError('Expected an explicit list of installed module packages');
  const packages = new Map(), features = [], migrations = new Map(), resources = new Map();
  const runtime = new Map(), fingerprints = new Map();
  const factories = new Map(stages.map(stage => [stage, new Map()]));
  for (const item of installed) {
    const { id, title, version = '1.0.0', features: declarations } = item ?? {};
    if (!validPackageId(id) || typeof title !== 'string' || !title.trim() ||
        typeof version !== 'string' || !versionNumber.test(version) || !Array.isArray(declarations) || !declarations.length ||
        declarations.some(feature => !feature || typeof feature !== 'object' || Array.isArray(feature))) {
      throw new TypeError('Invalid module package manifest');
    }
    if (packages.has(id)) throw new Error(`Duplicate module package ${id}`);
    packages.set(id, Object.freeze({ id, title, version, features: Object.freeze(declarations.map(feature => feature.id)) }));
    for (const feature of declarations) features.push({ ...feature, packageId: id, packageTitle: title, packageVersion: version, version: feature.version ?? version });
    for (const [key, up] of entries(item.migrations, `migrations for ${id}`)) {
      const number = Number(key);
      if (!/^[1-9]\d*$/.test(key) || !Number.isSafeInteger(number) || number < 7 || !synchronous(up)) {
        throw new TypeError(`Invalid module migration ${key} in ${id}; migration numbers 1–6 are reserved`);
      }
      if (migrations.has(number)) throw new Error(`Duplicate migration ${number} in ${id} and ${migrations.get(number).packageId}`);
      migrations.set(number, Object.freeze({ number, packageId: id, up }));
    }
    for (const [stage, implementations] of factories) for (const [key, factory] of entries(item[stage], `${stage} for ${id}`)) {
      if (!/^[a-z][A-Za-z0-9]*$/.test(key) || key in Object.prototype || !synchronous(factory)) {
        throw new TypeError(`Invalid module ${stage} key ${key} in ${id}`);
      }
      if (implementations.has(key)) throw new Error(`Duplicate ${stage} key ${key} in ${id}`);
      implementations.set(key, factory);
    }
    for (const [path, resource] of entries(item.resources, `resources for ${id}`)) {
      if (!shellPaths.has(path) || resource?.file?.protocol !== 'file:' || typeof resource.type !== 'string' ||
          (resource.bundle === true && resource.type !== 'text/javascript; charset=utf-8')) throw new TypeError(`Invalid shared module resource ${path} in ${id}`);
      if (resources.has(path)) throw new Error(`Duplicate shared module resource ${path}`);
      resources.set(path, Object.freeze({ path, file: resource.file.href, type: resource.type, bundle: resource.bundle === true }));
    }
    for (const [key, hooks] of [['runtime', runtime], ['workerIdentity', fingerprints]]) if (item[key] !== undefined) {
      if (!synchronous(item[key])) throw new TypeError(`Invalid module ${key} hook for ${id}`);
      hooks.set(id, item[key]);
    }
  }
  const registry = createModuleRegistry(features);
  return Object.freeze({ packages: Object.freeze([...packages.values()]), registry,
    migrations: Object.freeze([...migrations.values()].sort((a, b) => a.number - b.number)),
    resources: Object.freeze([...resources.values()]),
    start: (input, baseServices = {}) => startRuntime(runtime, input, baseServices),
    workerIdentity(settings) {
      const installedRelease = [...packages.values()].map(({ id, version, features }) => [id, version, features]);
      const configuration = [...fingerprints].map(([id, hook]) => {
        const parts = buildValue(hook, settings, `worker identity of ${id}`);
        if (!Array.isArray(parts) || parts.some(value => typeof value !== 'string')) throw new TypeError(`Invalid worker identity parts for ${id}`);
        return [id, parts];
      });
      return [installedRelease, registry.policy, [...migrations.keys()].sort((a, b) => a - b), configuration];
    },
    build(stage, input) {
      if (!factories.has(stage)) throw new TypeError(`Unknown module lifecycle stage ${stage}`);
      return Object.freeze(Object.fromEntries([...factories.get(stage)].map(([key, factory]) =>
        [key, buildValue(factory, input, `${stage} key ${key}`)])));
    },
  });
}
