import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { serve, visit, update, payload } from '../Support/http.mjs';

async function fixture(t) {
  const { createLivewire, Component, html } = await import('../../packages/wire-node/src/index.mjs');
  class Counter extends Component {
    static models = { label: 'string', 'form.name': 'string' };
    static actions = ['increment'];
    state = { count: 0, label: '', form: { name: '', role: 'viewer' } };
    mount({ id }) { this.state.label = id ?? 'guest'; }
    increment(step = 1) { this.state.count += step; }
    privateMethod() { throw new Error('not a browser action'); }
    render() { return html`<article><h1>${this.state.label}</h1><strong>${this.state.count}</strong><p>${this.state.form.name}</p></article>`; }
  }
  const app = createLivewire({ secret: randomBytes(32) });
  app.component('counter', Counter);
  app.page('/', 'counter');
  app.page('/counter/:id', 'counter');
  return { base: await serve(t, app.handler()), app, Counter };
}

test('initial GET mounts a component with route props and escaped HTML', async t => {
  const { base } = await fixture(t);
  const page = await visit(base, '/counter/%3Cscript%3E');
  assert.equal(page.response.status, 200);
  assert.match(page.text, /<h1>&lt;script&gt;<\/h1>/);
  assert.equal(payload(page.snapshot).name, 'counter');
  assert.ok(page.csrf);
  assert.match(page.response.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  assert.equal((await fetch(base + '/missing')).status, 404);
});

test('update hydrates state, applies nested models, executes an allowed action and renders', async t => {
  const { base } = await fixture(t);
  const page = await visit(base);
  const reply = await update(base, page, [{ snapshot: page.snapshot, updates: [['form.name', '<Sam>']], calls: [{ method: 'increment', args: [3] }] }]);
  assert.equal(reply.status, 200);
  const { components: [result] } = await reply.json();
  assert.match(result.html, /<strong>3<\/strong><p>&lt;Sam&gt;<\/p>/);
  assert.equal(payload(result.snapshot).state.count, 3);
  const later = await update(base, page, [{ snapshot: result.snapshot, calls: [{ method: 'increment' }] }]);
  assert.equal(payload((await later.json()).components[0].snapshot).state.count, 4);
});

test('signed state is rejected if it changes after render', async t => {
  const { base } = await fixture(t);
  const page = await visit(base);
  const [data, sig] = page.snapshot.split('.');
  const altered = Buffer.from(JSON.stringify({ ...payload(page.snapshot), state: { count: 100 } })).toString('base64url');
  assert.notEqual(altered, data);
  const response = await update(base, page, [{ snapshot: `${altered}.${sig}` }]);
  assert.equal(response.status, 403);
});

test('a snapshot cannot be refreshed in a different browser session', async t => {
  const { base } = await fixture(t);
  const first = await visit(base), second = await visit(base);
  assert.notEqual(first.cookie, second.cookie);
  assert.equal((await update(base, second, [{ snapshot: first.snapshot }])).status, 403);
});

test('mutations reject cross-origin or missing CSRF credentials', async t => {
  const { base } = await fixture(t);
  const page = await visit(base);
  assert.equal((await update(base, page, undefined, { origin: 'https://example.invalid' })).status, 403);
  assert.equal((await update(base, page, undefined, { 'x-wire-csrf': '' })).status, 403);
});

test('only declared writable paths and actions are callable', async t => {
  const { base } = await fixture(t);
  const page = await visit(base);
  for (const [updates, calls] of [
    [[['count', 100]], []], [[['form', { role: 'owner' }]], []], [[['form.__proto__.role', 'owner']], []],
    [[['form.name', 42]], []], [[], [{ method: 'privateMethod' }]], [[], [{ method: 'render' }]],
  ]) assert.equal((await update(base, page, [{ snapshot: page.snapshot, updates, calls }])).status, 422);
});

test('a batch round trip returns results in request order and detects duplicate snapshots', async t => {
  const { base } = await fixture(t);
  const one = await visit(base);
  const page = await fetch(base, { headers: { cookie: one.cookie } }).then(r => r.text());
  const two = page.match(/wire:snapshot="([^"]+)"/)[1];
  const input = [one.snapshot, two].map((snapshot, i) => ({ snapshot, calls: [{ method: 'increment', args: [i + 1] }] }));
  const reply = await update(base, one, input);
  assert.equal(reply.status, 200);
  assert.deepEqual((await reply.json()).components.map(r => payload(r.snapshot).state.count), [1, 2]);
  assert.equal((await update(base, one, [input[0], input[0]])).status, 422);
});
