import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createLivewire, defineComponent, html } from '../../packages/wire-node/src/index.mjs';
import { serve, visit, update } from '../Support/http.mjs';

const argv = fileURLToPath(new URL('../../packages/wire-node/bin/wire-node.mjs', import.meta.url));
const scratch = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'hermes', 'cache', 'scratch') : process.env.WIRE_TEST_TMP ?? '/tmp';
const run = (...args) => execFileSync(process.execPath, [argv, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

async function outputDir(t) {
  await mkdir(scratch, { recursive: true });
  const directory = await mkdtemp(join(scratch, 'wire-node-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('CLI scaffolds importable single and split components and refuses overwrites', async t => {
  const out = await outputDir(t);
  run('make', 'demo.counter', '--dir', out);
  const filename = join(out, 'demo', 'counter.mjs');
  const source = await readFile(filename, 'utf8');
  assert.match(source, /defineComponent/);
  assert.throws(() => run('make', 'demo.counter', '--dir', out), /already exists/);
  assert.throws(() => run('make', '../no', '--dir', out), /component name/);
  assert.equal(await readFile(filename, 'utf8'), source);
  const path = join(out, 'list.mjs');
  run('make', 'list', '--dir', out, '--split');
  assert.match(await readFile(path, 'utf8'), /list.view.mjs/);
});

test('testing API exercises the registered component over real HTTP and assertions chain', async t => {
  const { testComponent } = await import('../../packages/wire-node/src/testing.mjs');
  const Sample = defineComponent({ state: { n: 0 }, models: { n: 'integer' }, actions: ['inc'], inc() { this.state.n++; },
    render() { return html`<span>${this.state.n} items</span>`; } });
  const app = createLivewire().component('sample', Sample).page('/', 'sample');
  const client = await testComponent(app);
  t.after(() => client.close());
  client.assertSee('0 items');
  await client.set('n', 2);
  await client.call('inc');
  client.assertState('n', 3).assertSee('3 items');
});

test('plugins can register component assets served from a fixed URL', async t => {
  const Demo = defineComponent({ assets: { styles: ['/test.css'] }, render() { return html`<main>ready</main>`; } });
  const dir = await outputDir(t);
  const { writeFile } = await import('node:fs/promises');
  const css = join(dir, 'fixed.css');
  await writeFile(css, 'main { color: green; }');
  const app = createLivewire().use(instance => instance.component('sample', Demo).resource('/test.css', pathToFileURL(css), 'text/css; charset=utf-8'))
    .page('/', 'sample');
  const base = await serve(t, app.handler());
  assert.match((await visit(base)).text, /href="\/test.css"/);
  const response = await fetch(base + '/test.css');
  assert.equal(response.status, 200);
  assert.match(await response.text(), /color: green/);
});

test('release markers reject snapshots from a different build using the same configured secret', async t => {
  const { randomBytes } = await import('node:crypto');
  const secret = randomBytes(32);
  const Sample = defineComponent({ render() { return html`<span>example</span>`; } });
  const setup = release => serve(t, createLivewire({ secret, release }).component('sample', Sample).page('/', 'sample').handler());
  const first = await setup('first'), second = await setup('second');
  const page = await visit(first);
  assert.equal((await update(second, page)).status, 409);
});
