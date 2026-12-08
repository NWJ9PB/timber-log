import assert from 'node:assert/strict';
import test from 'node:test';
import { Component, createLivewire, html, memoryFileStore } from '../../packages/wire-node/src/index.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { serve, visit, update, payload } from '../Support/http.mjs';

class Sample extends Component {
  static actions = { lookup: { json: true }, later: { transition: 'forward' }, export: {} };
  static models = { query: 'string' };
  static styles = ':scope { color: green; }';
  static rules = { query: 'required|min:2' };
  state = { query: '', step: 1 };
  async lookup() { await this.validate(); return [{ text: this.state.query }]; }
  later() { ++this.state.step; }
  export() { this.download('result.txt', 'ok'); }
  render() { return html`<main wire:transition="page">Step ${this.state.step}</main>`; }
}
const setup = (t, options) => serve(t, createLivewire(options).component('sample', Sample).page('/', 'sample').handler());
const result = async r => (await r.json()).components[0];

test('JSON actions return values without morphing and report structured validation errors', async t => {
  const base = await setup(t), page = await visit(base);
  const invalid = await update(base, page, [{ snapshot: page.snapshot, calls: [{ method: 'lookup' }] }]).then(result);
  assert.equal(invalid.html, null);
  assert.ok(invalid.actionErrors[0].query.length);
  const valid = await update(base, page, [{ snapshot: invalid.snapshot, updates: [['query', 'matching']], calls: [{ method: 'lookup' }] }]).then(result);
  assert.equal(valid.html, null);
  assert.deepEqual(valid.returns[0], [{ text: 'matching' }]);
  assert.equal(payload(valid.snapshot).state.query, 'matching');
});

test('actions attach a named view-transition effect; inline CSS is served under a component scope', async t => {
  const base = await setup(t), page = await visit(base);
  assert.match(page.text, /href="\/_wire\/styles\/sample.css"/);
  const style = await fetch(base + '/_wire/styles/sample.css');
  assert.match(await style.text(), /@scope.*wire\\:name=.*color: green/s);
  const changed = await update(base, page, [{ snapshot: page.snapshot, calls: [{ method: 'later' }] }]).then(result);
  assert.equal(changed.effects.transition, 'forward');
  assert.match(changed.html, /Step 2/);
});

test('parallel requests cannot consume the same download even with an asynchronous file store', async t => {
  const underlying = memoryFileStore();
  const fileStore = { ...underlying, async get(key) { const entry = underlying.get(key); await delay(75); return entry; } };
  const base = await setup(t, { fileStore }), page = await visit(base);
  const response = await update(base, page, [{ snapshot: page.snapshot, calls: [{ method: 'export' }] }]).then(result);
  const url = base + response.effects.downloads[0];
  const responses = await Promise.all([0, 1].map(() => fetch(url, { headers: { cookie: page.cookie } })));
  assert.deepEqual(responses.map(reply => reply.status).sort(), [200, 404]);
});
