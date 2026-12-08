import assert from 'node:assert/strict';
import test from 'node:test';
import { Component, createLivewire, html } from '../../packages/wire-node/src/index.mjs';
import { serve, visit, update, payload } from '../Support/http.mjs';

const getResult = async response => (await response.json()).components[0];
async function fixture(t, Type, options, configure) {
  const app = createLivewire(options).component('subject', Type).page('/', 'subject');
  await configure?.(app);
  return serve(t, app.handler());
}

class Profile extends Component {
  static models = { 'form.email': 'string', 'form.name': 'string', 'form.rows.*.label': 'string' };
  static locked = ['form.role'];
  static actions = ['save', 'clear'];
  static rules = { 'form.email': 'required|email', 'form.name': 'required|min:2', 'form.rows.*.label': 'required' };
  static validateOnUpdate = ['form.email'];
  state = { form: { email: '', name: '', role: 'guest', rows: [{ label: '' }] }, saved: false };
  async save() { await this.form('form').validate(); this.state.saved = true; }
  clear() { this.reset('form'); this.resetValidation(); }
  render() { return html`<div>${this.error('form.email')}|${this.error('form.rows.0.label')}|${this.state.saved}</div>`; }
}

test('async validation preserves errors across hydration, checks wildcard fields, and blocks the action', async t => {
  const base = await fixture(t, Profile), page = await visit(base);
  const failed = await update(base, page, [{ snapshot: page.snapshot,
    updates: [['form.email', 'bad'], ['form.name', 'Ada']], calls: [{ method: 'save' }] }]).then(getResult);
  assert.match(failed.html, /form.email must be an email/);
  const badState = payload(failed.snapshot);
  assert.equal(badState.state.saved, false);
  assert.ok(badState.errors['form.rows.0.label']);
  const next = await update(base, page, [{ snapshot: failed.snapshot, updates: [['form.email', 'ada@example.test']] }]).then(getResult);
  assert.equal(payload(next.snapshot).errors['form.email'], undefined);
  const saved = await update(base, page, [{ snapshot: next.snapshot, updates: [['form.rows.0.label', 'done']], calls: [{ method: 'save' }] }]).then(getResult);
  assert.equal(payload(saved.snapshot).state.saved, true);
  assert.deepEqual(payload(saved.snapshot).errors, {});
  const reset = await update(base, page, [{ snapshot: saved.snapshot, calls: [{ method: 'clear' }] }]).then(getResult);
  assert.equal(payload(reset.snapshot).state.form.email, '');
});

class Filter extends Component {
  static models = { page: 'integer', search: 'string' };
  static url = { page: { as: 'p', history: true }, search: 'q' };
  static session = ['search'];
  static actions = ['forward'];
  static computed = { result() { return this.paginate(['a', 'b', 'c', 'd'], { perPage: 1 }); } };
  state = { page: 1, search: '' };
  forward() { this.nextPage(); }
  async render() { return html`<article>${(await this.computed('result')).items[0]}:${this.state.search}</article>`; }
}

test('URL state and pagination produce history effects and session settings survive a fresh GET', async t => {
  const base = await fixture(t, Filter), page = await visit(base, '/?p=2&q=given');
  assert.match(page.text, /b:given/);
  const next = await update(base, page, [{ snapshot: page.snapshot, updates: [['search', 'changed']], calls: [{ method: 'forward' }] }]).then(getResult);
  assert.match(next.html, /c:changed/);
  assert.deepEqual(next.effects.url, [{ key: 'p', value: '3', push: true }, { key: 'q', value: 'changed', push: false }]);
  const fresh = await fetch(base, { headers: { cookie: page.cookie } }).then(r => r.text());
  assert.match(fresh, /a:changed/);
});

class Types extends Component {
  static actions = ['advance'];
  static models = { date: 'string' };
  state = { date: new Date('2026-01-01T00:00:00Z'), values: new Map([['bag', new Set([1, 2])]]), big: 12345678901234567890n };
  advance() { this.state.date.setUTCDate(this.state.date.getUTCDate() + 1); this.state.values.get('bag').add(3); this.state.big++; }
  render() { return html`<p>${this.state.date.toISOString()} ${this.state.values.get('bag').size} ${this.state.big}</p>`; }
}

test('registered synthesizers rehydrate native objects without permitting browser type replacement', async t => {
  const base = await fixture(t, Types), page = await visit(base);
  const updated = await update(base, page, [{ snapshot: page.snapshot, calls: [{ method: 'advance' }] }]).then(getResult);
  assert.match(updated.html, /2026-01-02T00:00:00.000Z 3 12345678901234567891/);
  const rejected = await update(base, page, [{ snapshot: updated.snapshot, updates: [['date', '2026-01-01']] }]);
  assert.equal(rejected.status, 422);
});

class Receiver extends Component {
  static listeners = { notice: 'received' };
  static actions = { telemetry: { async: true }, normal: {} };
  state = { value: 0 };
  received(detail) { this.state.value = detail.value; }
  telemetry() { this.state.value = 99; return { recorded: true }; }
  normal() { this.state.value++; }
  render() { return html`<div>${this.state.value}</div>`; }
}

test('an event calls its registered listener without exposing the listener as an ordinary action', async t => {
  const base = await fixture(t, Receiver), page = await visit(base);
  const received = await update(base, page, [{ snapshot: page.snapshot, calls: [{ method: '$event', args: ['notice', { value: 42 }] }] }]).then(getResult);
  assert.match(received.html, />42<\/div>/);
  assert.equal((await update(base, page, [{ snapshot: received.snapshot, calls: [{ method: 'received', args: [{ value: 0 }] }] }])).status, 422);
});

test('detached async actions return data without overwriting the committed snapshot', async t => {
  const base = await fixture(t, Receiver), page = await visit(base);
  const result = await update(base, page, [{ snapshot: page.snapshot, async: true, calls: [{ method: 'telemetry' }] }]).then(getResult);
  assert.equal(result.html, null);
  assert.equal(result.snapshot, page.snapshot);
  assert.deepEqual(result.returns, [{ recorded: true }]);
  assert.equal((await update(base, page, [{ snapshot: page.snapshot, async: true, calls: [{ method: 'normal' }] }])).status, 422);
});

test('route middleware and authenticated identity are rechecked on updates', async t => {
  let identity = 'user-a', permitted = true;
  const base = await fixture(t, Receiver, { getContext: () => ({ identity }), middleware: [() => permitted] });
  const page = await visit(base);
  permitted = false;
  const forbidden = await update(base, page).then(getResult);
  assert.equal(forbidden.error.status, 403);
  permitted = true; identity = 'user-b';
  assert.equal((await update(base, page)).status, 403);
});
