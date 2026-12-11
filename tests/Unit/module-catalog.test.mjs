import assert from 'node:assert/strict';
import test from 'node:test';
import * as installed from '../../modules/index.mjs';
import { createModuleCatalog } from '../../app/Services/ModuleCatalog.mjs';
import { openAccounts } from '../../app/Models/AccountStore.mjs';
import { createStarterApp } from '../../bootstrap/app.mjs';
import { serve } from '../Support/http.mjs';
import { freshDatabase } from '../Support/fresh-database.mjs';
import { loadConfiguration } from '../../config/app.mjs';
import * as shardLink from '../../app/Services/ShardLink.mjs';
import { dirname, join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';

const { sharedIdentity } = shardLink;
const packageIds = ['authentication', 'workspace', 'administration', 'public-site', 'event-ticketing', 'api', 'gate-turnstile'];

test('every installed repository uses the same manifest and owns its existing feature IDs', async () => {
  const { appModuleCatalog: catalog, appModules } = installed;
  assert.ok(catalog, 'expected the application to assemble one module catalog');
  assert.equal(catalog.registry, appModules);
  assert.deepEqual(catalog.packages.map(entry => entry.id), packageIds);
  for (const id of packageIds) {
    const entry = (await import(`../../modules/${id}/module.mjs`)).default;
    assert.equal(entry?.id, id);
    const summary = catalog.packages.find(item => item.id === id);
    assert.deepEqual(summary.features, entry.features.map(feature => feature.id));
    for (const feature of entry.features) assert.equal(appModules.view().row(feature.id).packageId, id);
  }
  assert.equal(appModules.matchRequest('/admin/modules', 'GET').moduleId, 'module-manager');
  assert.equal(appModules.matchRequest('/gate-turnstile', 'GET').moduleId, 'gate-turnstile');
});

const notes = {
  id: 'module-fixture', title: 'Fixture package', features: [{ id: 'catalog-notes', title: 'Notes', area: 'workspace', defaultEnabled: false }],
  migrations: { 900(db) { db.exec("CREATE TABLE IF NOT EXISTS catalog_notes (value TEXT PRIMARY KEY); INSERT OR IGNORE INTO catalog_notes VALUES ('fixture');"); } },
  models: { catalogNotes: ({ db }) => ({ read: () => db.prepare('SELECT value FROM catalog_notes').get().value }) },
};

test('package migrations and models are registered even while its feature is disabled', () => {
  const catalog = createModuleCatalog([...installed.modulePackages.filter(entry => entry.id !== 'gate-turnstile'), notes]);
  assert.equal(catalog.registry.view().isEnabled('catalog-notes'), false);
  const store = openAccounts({ moduleCatalog: catalog });
  try {
    assert.ok(store.catalogNotes, 'an installed package should supply its store without editing AccountStore');
    assert.equal(store.catalogNotes.read(), 'fixture');
    assert.equal(Object.hasOwn(store, 'gateTurnstile'), false);
  } finally { store.close(); }
});

test('duplicate migration numbers and model keys fail rather than shadowing a package', () => {
  const twin = { id: 'companion', title: 'Companion', features: [{ id: 'other-notes', title: 'Other notes', area: 'workspace' }] };
  assert.throws(() => createModuleCatalog([notes, { ...twin, migrations: notes.migrations }]), /duplicate migration.*900/i);
  assert.throws(() => createModuleCatalog([notes, { ...twin, models: notes.models }]), /duplicate models.*catalogNotes/i);
});

test('generator migrations fail validation rather than silently doing nothing', () => {
  assert.throws(() => createModuleCatalog([{ ...notes, migrations: { *901() { yield null; } } }]), /migration 901/i);
});

test('module teardown runs once when draining sockets and then closing', () => {
  const order = [];
  const catalog = createModuleCatalog([{ ...notes, runtime: () => ({
    closeSockets() { order.push('drain'); }, close() { order.push('close'); },
  }) }]);
  const runtime = catalog.start({});
  runtime.closeSockets();
  runtime.close();
  runtime.close();
  assert.deepEqual(order, ['drain', 'close']);
});

test('a valid cleanup is still run if another callback from the same hook is invalid', () => {
  let closed = false;
  const catalog = createModuleCatalog([{ ...notes, runtime: () => ({ closeSockets: true, close() { closed = true; } }) }]);
  assert.throws(() => catalog.start({}), /invalid module runtime/i);
  assert.equal(closed, true);
});

test('a throwing mail provider closes the account database', () => {
  let opened;
  const fixture = { ...notes, models: { captureDatabase: ({ db }) => { opened = db; return {}; } } };
  const packages = installed.modulePackages.map(entry => entry.id === 'authentication' ? { ...entry,
    providers: { ...entry.providers, mailer: () => () => { throw new Error('fixture mailer stopped boot'); } },
  } : entry);
  const catalog = createModuleCatalog([...packages, fixture]);
  try {
    assert.throws(() => createStarterApp({ moduleCatalog: catalog }), /fixture mailer stopped boot/);
    assert.ok(opened);
    assert.throws(() => opened.prepare('SELECT 1'), /not open|closed/i);
  } finally { if (opened?.isOpen) opened.close(); }
});

test('same-version catalog policies must not yield the same worker identity', () => {
  const a = createModuleCatalog([notes]);
  const b = createModuleCatalog([{ ...notes, features: [{ ...notes.features[0], defaultEnabled: true }] }]);
  assert.notDeepEqual(a.workerIdentity({}), b.workerIdentity({}));
});

test('the linked build digest detects source changes without a package version bump', async t => {
  const { filename, cleanup } = await freshDatabase();
  t.after(cleanup);
  const root = dirname(filename), source = join(root, 'feature');
  await mkdir(source);
  const controller = join(source, 'controller.mjs');
  await writeFile(controller, 'export const result = "first";\n');
  assert.equal(typeof shardLink.hashDeploymentSources, 'function');
  const first = await shardLink.hashDeploymentSources(root, ['feature']);
  await mkdir(join(source, 'tests'));
  await writeFile(join(source, 'tests', 'fixture.mjs'), 'export const fixture = true;\n');
  assert.equal(await shardLink.hashDeploymentSources(root, ['feature']), first);
  await writeFile(controller, 'export const result = "second";\n');
  assert.notEqual(await shardLink.hashDeploymentSources(root, ['feature']), first);
});

test('an authorized linked worker opens the existing schema without running package migrations', async t => {
  const { filename, cleanup } = await freshDatabase();
  t.after(cleanup);
  let opened = 0;
  const fixture = { ...notes, migrations: { 900(db) { opened++; notes.migrations[900](db); } } };
  const moduleCatalog = createModuleCatalog([...installed.modulePackages, fixture]);
  openAccounts({ filename, moduleCatalog }).close();
  assert.equal(opened, 1);
  createStarterApp({ database: filename, moduleCatalog, linkedWorker: true }).close();
  assert.equal(opened, 1);
});

test('a catalog cannot drop credential revocation from a database that has installed credential stores', async t => {
  const { filename, cleanup } = await freshDatabase();
  t.after(cleanup);
  openAccounts({ filename }).close();
  const catalog = createModuleCatalog(installed.modulePackages.filter(entry => entry.id !== 'api'));
  assert.throws(() => openAccounts({ filename, moduleCatalog: catalog }).close(), /keep.*apiTokens.*installed/i);
});

test('an additional package can start a route with its own data, configuration and teardown', async t => {
  const { filename, cleanup } = await freshDatabase();
  t.after(cleanup);
  let disposed = 0;
  const fixture = { ...notes, features: [{ ...notes.features[0], defaultEnabled: true,
    native: [{ path: '/catalog-notes', methods: ['GET'], access: 'public', handle(ctx, { fixtureReply }) { ctx.res.end(fixtureReply(ctx)); } }],
  }], configuration: { fixtureLabel: env => env.FIXTURE_MODULE_LABEL },
  accountServices: { catalogNotes: ({ store }) => store.catalogNotes },
  runtime({ settings, auth }) {
    return { context: { fixtureLabel: settings.fixtureLabel },
      services: { fixtureReply: ctx => `${ctx.fixtureLabel}: ${auth.catalogNotes.read()}` }, close() { disposed++; } };
  }, workerIdentity: settings => [settings.fixtureLabel ?? ''] };
  const catalog = createModuleCatalog([...installed.modulePackages.filter(entry => entry.id !== 'event-ticketing'), fixture]);
  const settings = await loadConfiguration({ root: dirname(filename), env: { FIXTURE_MODULE_LABEL: 'custom', WIRE_DATABASE: filename,
    WIRE_SECRET: 'catalog fixture signing key, not a secret' }, moduleCatalog: catalog });
  const app = createStarterApp({ ...settings, moduleCatalog: catalog });
  try {
    const base = await serve(t, app.handler());
    const response = await fetch(base + '/catalog-notes');
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'custom: fixture');
    assert.equal((await fetch(base + '/tickets')).status, 404);
    assert.notEqual(await sharedIdentity(settings, catalog), await sharedIdentity({ ...settings, fixtureLabel: 'other' }, catalog));
    assert.notEqual(await sharedIdentity(settings, catalog), await sharedIdentity(settings));
  } finally { app.close(); }
  app.close();
  assert.equal(disposed, 1);
});
