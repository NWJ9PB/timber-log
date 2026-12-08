import test from 'node:test';
import assert from 'node:assert/strict';

import { createLivewire, Component, html, raw } from '../../packages/wire-node/src/index.mjs';
import { launch, monitor } from '../Support/browser.mjs';
import { serve } from '../Support/http.mjs';

class Box extends Component {
  static models = { name: 'string', active: 'boolean' };
  static actions = ['add', 'greet', 'slow', 'emit'];
  state = { name: '', active: false, count: 0, message: '' };
  add(step) { this.state.count += step; }
  greet(prefix) { this.state.message = `${prefix} ${this.state.name}`; }

  emit() { this.dispatch('notice', { value: this.state.count }); }
  render() {
    return html`<section><button class="add" wire:click="add(2)">Add</button>
      <form wire:submit="greet('Hello')"><label>Name <input wire:model="name"></label>
      <button class="submit">Say hello</button></form>
      <input type="checkbox" class="check" wire:model.live="active">
      <strong class="count">${this.state.count}</strong><p class="message">${this.state.message}</p>
      <span class="active">${this.state.active}</span><span class="local" wire:text="name"></span>
      <p class="dirty" wire:dirty wire:target="name">Unsaved</p>
      <p class="loading" wire:loading wire:target="slow">Saving…</p>
      <button class="slow" wire:click="slow">Slow</button><button class="emit" wire:click="emit">Emit</button>
      <i class="ignored" wire:ignore>${this.state.count}</i>
      <div x-data><button class="alpine" x-on:click="$wire.add(5)">Alpine</button></div></section>`;
  }
}

async function fixture(t, { slowGate } = {}) {
  const app = createLivewire();
  class TestBox extends Box {
    async slow() { await slowGate; this.state.count++; }
  }
  app.component('box', TestBox).page('/', 'box', { layout: ({assets, content}) => html`<!doctype html><html><head>
     <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; object-src 'none'">${assets}</head>
     <body>${raw(content)}</body></html>` });
  const base = await serve(t, app.handler((req, res) => {
    res.writeHead(req.url === '/favicon.ico' ? 204 : 404).end();
  }));
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = monitor(page);
  let posts = 0;
  page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/update')) posts++; });
  page.setDefaultTimeout(5_000);
  await page.goto(base);
  await page.waitForFunction(() => !!window.Livewire?.first());
  return { page, errors, requests: () => posts };
}

const text = (page, selector, value) => page.waitForFunction(([selector, value]) => document.querySelector(selector)?.textContent === value, [selector, value]);
const show = (page, selector, state) => page.locator(selector).waitFor({ state });

test('Chromium: deferred models, dirty status and submit work without inline JavaScript', async t => {
  const { page, errors, requests } = await fixture(t);
  await show(page, '.dirty', 'hidden');
  await page.getByLabel('Name').fill('Amina <3');
  await text(page, '.local', 'Amina <3');
  await show(page, '.dirty', 'visible');
  assert.equal(requests(), 0);
  await page.getByLabel('Name').press('Enter');
  await text(page, '.message', 'Hello Amina <3');
  await show(page, '.dirty', 'hidden');
  assert.equal(requests(), 1);
  assert.deepEqual(errors, []);
});

test('Chromium: morphing preserves ignored nodes and edits made during a request', async t => {
  const { promise: slowGate, resolve: release } = Promise.withResolvers();
  t.after(release);
  const { page, errors } = await fixture(t, { slowGate });
  await page.locator('.slow').click();
  await show(page, '.loading', 'visible');
  assert.ok(await page.locator('.slow').getAttribute('data-loading') !== null);
  await page.getByLabel('Name').fill('typed during fetch');
  await page.getByLabel('Name').press('Home');
  release();
  await text(page, '.count', '1');
  await show(page, '.loading', 'hidden');
  assert.equal(await page.locator('.ignored').textContent(), '0');
  assert.deepEqual(await page.getByLabel('Name').evaluate(el => [el.value, document.activeElement === el, el.selectionStart]), ['typed during fetch', true, 0]);
  await page.getByLabel('Name').press('Enter');
  await text(page, '.message', 'Hello typed during fetch');
  assert.deepEqual(errors, []);
});

test('Chromium: batched calls, live checkbox, browser events and Alpine $wire reach the server', async t => {
  const { page, errors, requests } = await fixture(t);
  await page.evaluate(() => { document.querySelector('.add').click(); document.querySelector('.add').click(); });
  await text(page, '.count', '4');
  assert.equal(requests(), 1);
  await page.locator('.check').check();
  await text(page, '.active', 'true');
  await page.locator('.alpine').click();
  await text(page, '.count', '9');
  await page.evaluate(() => Livewire.on('notice', event => { window.seen = event.detail.value; }));
  await page.locator('.emit').click();
  await page.waitForFunction(() => window.seen === 9);
  assert.deepEqual(errors, []);
});
