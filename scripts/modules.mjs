import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installedModuleIds, validPackageId } from '../modules/install-list.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const gitCheckout = existsSync(join(root, '.git'));
const moduleDirectory = new URL('../modules/', import.meta.url);

function git(args, { inherit = false, allow = [] } = {}) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'], windowsHide: true });
  if (result.error?.code === 'ENOENT') throw new Error('Install Git and put it on PATH to manage Baseplate modules.');
  if (result.error) throw result.error;
  if (result.status !== 0 && !allow.includes(result.status)) throw new Error(result.stderr?.trim() || `git ${args.slice(0, 2).join(' ')} failed.`);
  return result;
}

function moduleLayout() {
  const links = new Set();
  for (const entry of git(['ls-files', '--stage', '-z']).stdout.split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    const [mode, , stage] = entry.slice(0, tab).split(' ');
    const path = entry.slice(tab + 1);
    if (mode === '160000') {
      if (stage !== '0') throw new Error(`Resolve the submodule merge conflict at ${path}.`);
      links.add(path);
    } else if (/^modules\/[^/]+\/module\.mjs$/.test(path)) {
      throw new Error(`${path.slice(0, -'/module.mjs'.length)} must be a Git submodule. Use npm run modules:add.`);
    }
  }

  const declaredPaths = new Set();
  const declaredNames = new Set();
  if (existsSync(join(root, '.gitmodules'))) {
    const { stdout } = git(['config', '--file', '.gitmodules', '--null', '--get-regexp', '^submodule\\..*\\.path$'], { allow: [1] });
    for (const entry of stdout.split('\0').filter(Boolean)) {
      const newline = entry.indexOf('\n');
      const name = entry.slice(0, newline);
      const path = entry.slice(newline + 1);
      if (declaredPaths.has(path) || declaredNames.has(name)) throw new Error(`Duplicate submodule mapping in .gitmodules for ${path}.`);
      if (!links.has(path)) throw new Error(`${path} is declared in .gitmodules but is not recorded as a Git submodule.`);
      declaredPaths.add(path);
      declaredNames.add(name);
    }
  }
  for (const path of links) {
    if (!declaredPaths.has(path)) throw new Error(`Missing .gitmodules mapping for ${path}.`);
  }
  return links;
}

function submoduleStatus() {
  const lines = git(['submodule', 'status', '--recursive']).stdout.split(/\r?\n/);
  if (lines.some(line => line.startsWith('U'))) throw new Error('Resolve submodule merge conflicts before continuing.');
  return lines;
}

function checkCatalogFiles(command, links = new Set()) {
  const entry = new URL('index.mjs', moduleDirectory);
  if (!lstatSync(entry, { throwIfNoEntry: false })?.isFile()) throw new Error('Application catalog missing at modules/index.mjs.');
  const ids = installedModuleIds(moduleDirectory);
  if (command === 'pack' && gitCheckout) {
    const unpinned = ids.map(id => `modules/${id}`).filter(path => !links.has(path));
    if (unpinned.length) throw new Error(`Installed packages must be pinned before npm pack: ${unpinned.join(', ')}. Use npm run modules:add.`);
  }
  for (const id of ids) {
    const path = join(root, 'modules', id);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ||
        !lstatSync(join(path, 'module.mjs'), { throwIfNoEntry: false })?.isFile() ||
        (gitCheckout && !existsSync(join(path, '.git')))) throw new Error(`Installed package ${id} requires its own checkout and module.mjs at modules/${id}.`);
  }
  return { entry, ids };
}

async function checkModules(command) {
  const links = moduleLayout();
  let status = links.size ? submoduleStatus() : [];
  if (command === 'init' && status.some(line => line.startsWith('-'))) {
    // A recursive update could move an existing checkout. Never do that in an npm hook.
    if (status.some(line => line.startsWith('+'))) {
      throw new Error('Some submodules are missing and others are on different commits. Save your changes, then restore the pins with git submodule update --init --recursive.');
    }
    try { git(['submodule', 'update', '--init', '--recursive', '--checkout'], { inherit: true }); }
    catch (error) { throw new Error(`${error.message} Check Git access to the module repositories, then rerun npm run modules:init.`); }
    status = submoduleStatus();
  }
  const missing = status.filter(line => line.startsWith('-')).map(line => line.slice(line.indexOf(' ') + 1));
  if (missing.length) throw new Error(`Uninitialized submodules: ${missing.join(', ')}. Run npm run modules:init.`);
  if (command === 'init') return;
  const { entry, ids } = checkCatalogFiles(command, links);
  if (command === 'pack' && links.size) {
    if (status.some(line => line.startsWith('+'))) throw new Error('npm pack requires the pinned commits. Restore the pins or stage your intended submodule updates.');
    const { status: dirty } = git(['diff', '--quiet', '--ignore-submodules=none', '--', ...links], { allow: [1] });
    if (dirty) throw new Error('npm pack requires clean module worktrees. Save or remove uncommitted module changes before packing.');
  }
  // Development checks can compile trusted local code; release preflight is file and pin validation only.
  if (command === 'check') {
    const { appModuleCatalog } = await import(entry.href);
    const packages = appModuleCatalog?.packages;
    if (!Array.isArray(packages) || packages.length !== ids.length || packages.some((item, i) => item.id !== ids[i])) {
      throw new Error('modules/index.mjs must load the declared install list in order.');
    }
  }
}

function addModule(args) {
  const [name, repository] = args;
  if (args.length !== 2 || !validPackageId(name) || !repository.trim() || repository.startsWith('-')) {
    throw new Error('Usage: npm run modules:add -- <kebab-case-name> <repository-url>');
  }
  if (!gitCheckout) throw new Error('Add modules from a Baseplate Git checkout.');
  if (/^https?:\/\//i.test(repository)) {
    const { username, password, search, hash } = new URL(repository);
    if (username || password || search || hash) throw new Error('Use a repository URL without credentials, a query, or a fragment.');
  }
  moduleLayout();
  git(['submodule', 'add', '--name', name, '--', repository, `modules/${name}`], { inherit: true });
  console.log('Register the module in modules/installed.json, the catalog install list, before committing the parent.');
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'add') addModule(args);
  else if (!args.length && ['init', 'check', 'pack'].includes(command)) {
    // Tarball installs are complete already and may be inside an unrelated Git repo.
    if (gitCheckout) await checkModules(command);
    else if (command === 'pack' && existsSync(join(root, 'package.json'))) checkCatalogFiles(command);
  } else throw new Error('Use npm run modules:init, modules:check, or modules:add.');
} catch (error) {
  console.error(`Baseplate modules: ${error.message}`);
  process.exitCode = 1;
}
