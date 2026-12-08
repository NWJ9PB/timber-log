import test from 'node:test';
import assert from 'node:assert/strict';
import { createLivewire, Component, defineComponent, html } from '../../packages/wire-node/src/index.mjs';
import { serve, visit, update, payload } from '../Support/http.mjs';

const snapshots = text => [...text.matchAll(/wire:snapshot="([^"]+)"/g)].map(match => match[1]);
const result = async response => (await response.json()).components[0];

class Child extends Component {
  static reactive = ['label'];
  static actions = ['count'];
  static models = { value: 'string' };
  static modelable = 'value';
  state = { n: 0, value: '' };
  count() { ++this.state.n; }
  render() { return html`<p>child ${this.props.label}:${this.state.n}:${this.state.value}</p>`; }
}
class Parent extends Component {
  static actions = ['rename', 'unrelated'];
  static models = { value: 'string' };
  state = { name: 'first', value: 'initial', unrelated: 0 };
  rename() { this.state.name = 'second'; }
  unrelated() { ++this.state.unrelated; }
  async render() {
    return html`<div>parent ${this.state.unrelated}${await this.child('child', { label: this.state.name }, { key: 'one', model: 'value' })}</div>`;
  }
}

async function fixture(t, Type, options = {}) {
  const app = createLivewire(options).component('parent', Type).component('child', Child).page('/', 'parent');
  return serve(t, app.handler());
}

test('keyed child keeps its ID and state through an unrelated or reactive parent render', async t => {
  const base = await fixture(t, Parent);
  const page = await visit(base);
  const [parent, child] = snapshots(page.text);
  assert.match(page.text, /child first:0:initial/);
  const incremented = await update(base, page, [{ snapshot: child, calls: [{ method: 'count' }] }]).then(result);
  const kept = await update(base, page, [{ snapshot: parent, calls: [{ method: 'unrelated' }] }]).then(result);
  assert.ok(kept.html.includes(`data-wire-keep="${payload(child).id}"`));
  const rerender = await update(base, page, [{ snapshot: kept.snapshot, children: [incremented.snapshot],
    updates: [['value', 'parent value']], calls: [{ method: 'rename' }] }]).then(result);
  assert.match(rerender.html, /child second:1:parent value/);
  assert.equal(payload(snapshots(rerender.html)[1]).id, payload(child).id);
});

test('deferred components render their placeholder without calling mount until loaded', async t => {
  let mounts = 0;
  const Lazy = defineComponent({ lazy: 'defer', state: { value: '' }, mount() { mounts++; this.state.value = 'ready'; },
    placeholder() { return html`<article>waiting</article>`; }, render() { return html`<article>${this.state.value}</article>`; } });
  const base = await fixture(t, Lazy), page = await visit(base);
  assert.match(page.text, /wire:lazy="defer"[^>]*>waiting/);
  assert.equal(mounts, 0);
  const loaded = await update(base, page, [{ snapshot: page.snapshot, calls: [{ method: '$load' }] }]).then(result);
  assert.match(loaded.html, />ready<\/article>/);
  assert.equal(payload(loaded.snapshot).lazy, null);
  assert.equal(mounts, 1);
});

test('island-only updates skip the outer renderer and keep the shared state in the main snapshot', async t => {
  let rootRenders = 0;
  class Page extends Component {
    static islands = { metrics() { return html`<b>${this.state.count}</b>`; } };
    static actions = ['bump'];
    state = { count: 0 };
    bump() { this.state.count++; }
    async render() { rootRenders++; return html`<section>dashboard ${await this.island('metrics')}</section>`; }
  }
  const base = await fixture(t, Page), page = await visit(base);
  const reply = await update(base, page, [{ snapshot: page.snapshot, island: 'metrics', calls: [{ method: 'bump' }] }]).then(result);
  assert.equal(rootRenders, 1);
  assert.equal(reply.html, null);
  assert.match(reply.effects.island.html, /<b>1<\/b>/);
  assert.equal(payload(reply.snapshot).state.count, 1);
});
