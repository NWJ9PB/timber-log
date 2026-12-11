import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = new URL('../../scripts/modules.mjs', import.meta.url);
const installHelper = new URL('../../modules/install-list.mjs', import.meta.url);
const manifest = new URL('../../package.json', import.meta.url);
const scratch = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'hermes', 'cache', 'scratch') : tmpdir();

async function fixture(t) {
  await mkdir(scratch, { recursive: true });
  const folder = await mkdtemp(join(scratch, 'baseplate-module-scripts-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 4 }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  Object.assign(env, {
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(folder, 'gitconfig'), GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Module Fixture', GIT_AUTHOR_EMAIL: 'module@example.test',
    GIT_COMMITTER_NAME: 'Module Fixture', GIT_COMMITTER_EMAIL: 'module@example.test',
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always',
  });
  function run(cwd, command, args) {
    const result = spawnSync(command, args, { cwd, env, encoding: 'utf8', timeout: 20_000, windowsHide: true });
    assert.ifError(result.error);
    return result;
  }
  function git(cwd, ...args) {
    const result = run(cwd, 'git', args);
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  }
  async function repo(name) {
    const directory = join(folder, name);
    await mkdir(directory);
    git(directory, 'init', '-q', '-b', 'main');
    git(directory, 'commit', '-qm', 'Initial fixture', '--allow-empty');
    return directory;
  }
  async function parent() {
    const directory = await repo('baseplate');
    await mkdir(join(directory, 'scripts'));
    await copyFile(script, join(directory, 'scripts', 'modules.mjs'));
    await mkdir(join(directory, 'modules'));
    await copyFile(installHelper, join(directory, 'modules', 'install-list.mjs'));
    await writeFile(join(directory, 'modules', 'installed.json'), '[]\n');
    await writeFile(join(directory, 'modules', 'index.mjs'), 'import { loadInstalledModules } from "./install-list.mjs";\n' +
      'export const appModuleCatalog = { packages: await loadInstalledModules(new URL("./", import.meta.url)) };\n');
    git(directory, 'add', 'scripts', 'modules');
    git(directory, 'commit', '-qm', 'Install module tooling');
    return directory;
  }
  const cli = (cwd, ...args) => run(cwd, process.execPath, ['scripts/modules.mjs', ...args]);
  return { folder, repo, parent, git, cli };
}

test('npm modules:add stages a published module as one gitlink', async t => {
  const { scripts } = JSON.parse(await readFile(manifest, 'utf8'));
  assert.equal(scripts['modules:add'], 'node scripts/modules.mjs add');
  const { repo, parent, git, cli } = await fixture(t);
  const module = await repo('reports-module');
  await writeFile(join(module, 'module.mjs'), 'export const reports = [];\n');
  git(module, 'add', 'module.mjs');
  git(module, 'commit', '-qm', 'Add module manifest');
  const pin = git(module, 'rev-parse', 'HEAD');
  const root = await parent();

  const result = cli(root, 'add', 'reporting', '../reports-module');

  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(root, 'ls-files', '--stage', 'modules/reporting'), `160000 ${pin} 0\tmodules/reporting`);
  assert.equal(git(root, 'config', '-f', '.gitmodules', '--get', 'submodule.reporting.url'), '../reports-module');
  assert.deepEqual(git(root, 'diff', '--cached', '--name-only').split(/\r?\n/), ['.gitmodules', 'modules/reporting']);
});

test('development accepts a local module checkout, but releases require every installed package to be pinned', async t => {
  const { parent, git, cli } = await fixture(t);
  const root = await parent();
  const local = join(root, 'modules', 'reporting');
  await mkdir(local, { recursive: true });
  git(local, 'init', '-q', '-b', 'main');
  await writeFile(join(local, 'module.mjs'), 'export default { id: "reporting" };\n');
  await writeFile(join(root, 'modules', 'installed.json'), '["reporting"]\n');
  const check = cli(root, 'check');
  assert.equal(check.status, 0, check.stderr);
  await writeFile(join(local, 'module.mjs'), 'export default { id: "reporting" }; throw new Error("An unpinned manifest was executed");\n');
  const pack = cli(root, 'pack');
  assert.equal(pack.status, 1);
  assert.match(pack.stderr, /pinned.*modules\/reporting/);
  assert.doesNotMatch(pack.stderr, /unpinned manifest was executed/i);
});

test('prepack fails if the application catalog entry point is missing', async t => {
  const { parent, cli } = await fixture(t);
  const root = await parent();
  await rm(join(root, 'modules', 'index.mjs'), { force: true });
  const result = cli(root, 'pack');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /modules\/index\.mjs/);
});

test('module initialization restores nested pins in a plain clone without moving a developer branch', async t => {
  const { folder, repo, parent, git, cli } = await fixture(t);
  const shared = await repo('shared-tools');
  const module = await repo('reports-module');
  git(module, 'submodule', 'add', '-q', '--name', 'shared', '--', '../shared-tools', 'vendor/shared');
  git(module, 'commit', '-qm', 'Pin shared tools');
  const root = await parent();
  git(root, 'submodule', 'add', '-q', '--name', 'reporting', '--', '../reports-module', 'modules/reporting');
  git(root, 'commit', '-qm', 'Pin reporting');
  const clone = join(folder, 'plain-clone');
  git(folder, 'clone', '-q', '--no-recurse-submodules', root, clone);

  const missing = cli(clone, 'check');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /npm run modules:init/);
  const initialized = cli(clone, 'init');
  assert.equal(initialized.status, 0, initialized.stderr);
  const checkout = join(clone, 'modules', 'reporting');
  assert.equal(git(checkout, 'rev-parse', 'HEAD'), git(module, 'rev-parse', 'HEAD'));
  assert.equal(git(join(checkout, 'vendor', 'shared'), 'rev-parse', 'HEAD'), git(shared, 'rev-parse', 'HEAD'));
  const packed = cli(clone, 'pack');
  assert.equal(packed.status, 0, packed.stderr);

  git(checkout, 'switch', '-qc', 'working-branch');
  git(checkout, 'commit', '-qm', 'Local changes', '--allow-empty');
  const localHead = git(checkout, 'rev-parse', 'HEAD');
  for (const action of ['init', 'check']) {
    const ready = cli(clone, action);
    assert.equal(ready.status, 0, ready.stderr);
  }
  assert.equal(git(checkout, 'rev-parse', 'HEAD'), localHead);
  assert.equal(git(checkout, 'branch', '--show-current'), 'working-branch');
  const moved = cli(clone, 'pack');
  assert.equal(moved.status, 1);
  assert.match(moved.stderr, /pinned commits/);

  git(clone, 'add', 'modules/reporting');
  await writeFile(join(checkout, 'untracked.mjs'), 'export const draft = true;\n');
  const dirty = cli(clone, 'pack');
  assert.equal(dirty.status, 1);
  assert.match(dirty.stderr, /clean module/);
});

test('module preflight rejects duplicate declarations and copied module manifests', async t => {
  const { repo, parent, git, cli } = await fixture(t);
  const module = await repo('reports-module');
  const root = await parent();
  git(root, 'submodule', 'add', '-q', '--name', 'reporting', '--', module, 'modules/reporting');
  git(root, 'config', '-f', '.gitmodules', 'submodule.old-reporting.path', 'modules/reporting');
  const duplicate = cli(root, 'check');
  assert.equal(duplicate.status, 1);
  assert.match(duplicate.stderr, /[Dd]uplicate.*modules\/reporting/);

  git(root, 'config', '-f', '.gitmodules', '--remove-section', 'submodule.old-reporting');
  await mkdir(join(root, 'modules', 'copied'));
  await writeFile(join(root, 'modules', 'copied', 'module.mjs'), 'export const copied = [];\n');
  git(root, 'add', 'modules/copied');
  const vendored = cli(root, 'check');
  assert.equal(vendored.status, 1);
  assert.match(vendored.stderr, /modules\/copied.*Git submodule/);
});

test('module preflight skips an unpacked package even inside another Git worktree', async t => {
  const { repo, git, cli } = await fixture(t);
  const consumer = await repo('consumer');
  const installed = join(consumer, 'vendor', 'wire-node');
  await mkdir(join(installed, 'scripts'), { recursive: true });
  await copyFile(script, join(installed, 'scripts', 'modules.mjs'));
  await mkdir(join(installed, 'modules'));
  await copyFile(installHelper, join(installed, 'modules', 'install-list.mjs'));
  const before = git(consumer, 'status', '--porcelain');

  for (const action of ['init', 'check', 'pack']) {
    const result = cli(installed, action);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
  }
  assert.equal(git(consumer, 'status', '--porcelain'), before);
});
