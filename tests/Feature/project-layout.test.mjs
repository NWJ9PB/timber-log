import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { serve } from '../Support/http.mjs';

test('the Laravel-style front controller, web routes, migrations and resources are active', async t => {
  const manifest = JSON.parse(await readFile(resolve('package.json'), 'utf8'));
  assert.equal(manifest.scripts.start, 'node public/index.mjs');
  const { createStarterApp } = await import('../../bootstrap/app.mjs');
  const app = createStarterApp();
  const base = await serve(t, app.handler());
  t.after(() => app.close());
  const home = await fetch(base);
  assert.equal(home.status, 200);
  const content = await home.text();
  assert.equal(content.match(/<h1 data-workspace-name>([^<]*)<\/h1>/)?.[1], 'Baseplate');
  assert.equal(app.workspaceName(), 'Baseplate');
  assert.equal((await fetch(base + '/starter.css')).status, 200);
  assert.equal((await fetch(base + '/wire-mark.svg')).status, 200);
  assert.equal((await fetch(base + '/index.mjs')).status, 404);
});
