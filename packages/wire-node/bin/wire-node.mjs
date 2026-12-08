#!/usr/bin/env node
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const help = `wire-node make <component-name> [--dir components] [--class | --split] [--test]

Use lowercase names such as counter or admin.users. Existing files are never overwritten.`;

async function main(args) {
  if (args.length === 0 || ['--help', '-h', 'help'].includes(args[0])) { console.log(help); return; }
  const { positionals, values } = parseArgs({ args, allowPositionals: true,
    options: { dir: { type: 'string', default: 'components' }, class: { type: 'boolean' }, split: { type: 'boolean' }, test: { type: 'boolean' } } });
  const [command, name] = positionals;
  if (command !== 'make' || positionals.length !== 2 || values.class && values.split) throw new Error(help);
  if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*)*$/.test(name) || name.length > 96 ||
      name.split('.').some(part => /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(part))) throw new Error('Invalid component name');
  const parts = name.split('.');
  const leaf = parts.at(-1);
  const files = new Map();
  const view = '<section><button type="button" wire:click="increment">Increment</button> <strong>${state.count}</strong></section>';
  const render = values.split ? 'render() { return view(this.state); }' : `render() { const { state } = this; return html\`${view}\`; }`;
  const imports = values.split ? `import { defineComponent } from '@wire-node/core';\nimport { view } from './${leaf}.view.mjs';`
    : `import { ${values.class ? 'Component' : 'defineComponent'}, html } from '@wire-node/core';`;
  const source = values.class ? `export default class ${parts.map(v => v.split('-').map(s => s[0].toUpperCase() + s.slice(1)).join('')).join('')} extends Component {
  static actions = ['increment'];
  state = { count: 0 };
  increment() { this.state.count++; }
  ${render}
}\n` : `export default defineComponent({
  actions: ['increment'],
  state: { count: 0 },
  increment() { this.state.count++; },
  ${render},
});\n`;
  files.set(`${leaf}.mjs`, `${imports}\n\n${source}`);
  if (values.split) files.set(`${leaf}.view.mjs`, `import { html } from '@wire-node/core';\n\nexport const view = state => html\`${view}\`;\n`);
  if (values.test) files.set(`${leaf}.test.mjs`, `import test from 'node:test';
import { createLivewire } from '@wire-node/core';
import { testComponent } from '@wire-node/core/testing';
import Component from './${leaf}.mjs';

test('increments ${name}', async t => {
  const app = createLivewire().component('${name}', Component).page('/', '${name}');
  const client = await testComponent(app);
  t.after(() => client.close());
  await client.call('increment');
  client.assertState('count', 1);
});\n`);
  const root = resolve(values.dir, ...parts.slice(0, -1));
  const written = [];
  try {
    for (const [path, body] of files) {
      const absolute = join(root, path);
      await mkdir(dirname(absolute), { recursive: true });
      await writeFile(absolute, body, { encoding: 'utf8', flag: 'wx' });
      written.push(absolute);
    }
  } catch (error) {
    await Promise.allSettled(written.map(path => unlink(path)));
    if (error.code === 'EEXIST') throw new Error(`${error.path} already exists`);
    throw error;
  }
  for (const path of written) console.log(path);
}

try { await main(process.argv.slice(2)); }
catch (error) { console.error(error.message); process.exitCode = 1; }
