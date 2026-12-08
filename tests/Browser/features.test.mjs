import test from 'node:test';
import assert from 'node:assert/strict';
import { Component, createLivewire, html, raw } from '../../packages/wire-node/src/index.mjs';
import { launch, monitor } from '../Support/browser.mjs';
import { serve } from '../Support/http.mjs';

let unblock;
class Child extends Component {
  static actions = ['bump'];
  static models = { value: 'string' };
  static reactive = ['label'];
  static modelable = 'value';
  state = { count: 0, value: '' };
  bump() { this.state.count++; }
  render() { return html`<div><span id="child-count">${this.props.label}-${this.state.count}</span><input id="child-value" wire:model="value"><button wire:click="bump">Child up</button></div>`; }
}
class Dashboard extends Component {
  static actions = ['change', 'send', 'streamIt', 'saveFile', 'exportFile'];
  static models = { value: 'string', file: { type: 'string', nullable: true } };
  static uploads = { file: { maxBytes: 1000 } };
  static listeners = { notice: 'heard' };
  static islands = { stats() { return html`<b id="stats">Stats: ${this.state.ticks}</b>`; } };
  state = { value: 'initial', label: 'A', event: '', file: null, filename: '', ticks: 0 };
  change() { this.state.label = 'B'; }
  send() { this.dispatch('notice', { answer: 'heard' }); }
  heard({ answer }) { this.state.event = answer; }
  async streamIt() {
    await this.stream('log', 'streamed', { replace: true });
    await new Promise(resolve => { unblock = resolve; });
    this.state.ticks++;
  }
  async saveFile() { this.state.filename = (await this.uploaded('file')).name; }
  exportFile() { this.download('report.txt', 'report'); }
  async render() {
    return html`<main><div id="shell">${this.state.label}</div><input id="parent-value" wire:model="value">
      ${await this.child('child', { label: this.state.label }, { model: 'value' })}
      <button wire:click="change">Parent up</button><button wire:click="send">Send</button><p id="event">${this.state.event}</p>
      <input aria-label="Attachment" type="file" wire:model="file"><button wire:click="saveFile">Save file</button><p id="file">${this.state.filename}</p>
      <button wire:click="exportFile">Export</button><p id="stream" wire:stream="log">Waiting</p>
      <button wire:click="streamIt" wire:island="stats">Stream</button>${await this.island('stats', { lazy: 'defer' })}
      <template wire:teleport="#overlays"><button wire:click="send" id="teleported">From overlay</button></template></main>`;
  }
}
class Other extends Component { render() { return html`<main><h1>Other page</h1></main>`; } }

const layout = ({ title, assets, content }) => html`<!doctype html><html><head><title>${title}</title>${assets}</head><body>
  <header><a href="/" wire:navigate wire:current="selected">Dashboard</a><a href="/other" wire:navigate wire:current="selected">Other</a></header>
  <aside wire:persist="tray"><input aria-label="Local note"></aside><div id="overlays"></div>${raw(content)}</body></html>`;
const text = (page, selector, value) => page.waitForFunction(([sel, value]) => document.querySelector(sel)?.textContent === value, [selector, value]);

test('Chromium: reactive child, modelable binding, event listener, uploads and island streaming', async t => {
  t.after(() => unblock?.());
  const app = createLivewire().component('dashboard', Dashboard).component('child', Child).page('/', 'dashboard', { layout });
  const base = await serve(t, app.handler((req, res) => res.writeHead(req.url === '/favicon.ico' ? 204 : 404).end()));
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8_000);
  const errors = monitor(page);
  await page.goto(base);
  await text(page, '#stats', 'Stats: 0');
  await page.getByRole('button', { name: 'Child up' }).click();
  await text(page, '#child-count', 'A-1');
  await page.locator('#child-value').fill('linked');
  assert.equal(await page.locator('#parent-value').inputValue(), 'linked');
  await page.getByRole('button', { name: 'Parent up' }).click();
  await text(page, '#child-count', 'B-1');
  await page.locator('#teleported').click();
  await text(page, '#event', 'heard');
  await page.getByLabel('Attachment').setInputFiles({ name: 'browser.txt', mimeType: 'text/plain', buffer: Buffer.from('test') });
  await page.waitForFunction(() => Livewire.first().file != null);
  await page.getByRole('button', { name: 'Save file' }).click();
  await text(page, '#file', 'browser.txt');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export' }).click();
  assert.equal((await download).suggestedFilename(), 'report.txt');
  await page.getByRole('button', { name: 'Stream', exact: true }).click();
  await text(page, '#stream', 'streamed');
  assert.equal(await page.locator('#stats').textContent(), 'Stats: 0');
  unblock();
  await text(page, '#stats', 'Stats: 1');
  assert.deepEqual(errors, []);
});

test('Chromium: navigation updates title and selected link without losing persisted input or history', async t => {
  const app = createLivewire().component('dashboard', Other).component('other', Other)
    .page('/', 'dashboard', { layout, title: 'Dashboard' }).page('/other', 'other', { layout, title: 'Second' });
  const base = await serve(t, app.handler((req, res) => res.writeHead(req.url === '/favicon.ico' ? 204 : 404).end()));
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8_000);
  const errors = monitor(page);
  await page.goto(base);
  await page.waitForFunction(() => !!window.Livewire?.first());
  await page.evaluate(() => { window.spaProof = true; });
  await page.getByLabel('Local note').fill('kept');
  await page.getByRole('link', { name: 'Other' }).click();
  await page.waitForURL('**/other');
  await page.waitForFunction(() => document.title === 'Second');
  assert.equal(await page.evaluate(() => window.spaProof), true);
  assert.equal(await page.getByLabel('Local note').inputValue(), 'kept');
  assert.match(await page.getByRole('link', { name: 'Other' }).getAttribute('class'), /selected/);
  await page.goBack();
  await page.waitForFunction(() => document.title === 'Dashboard');
  assert.equal(await page.getByLabel('Local note').inputValue(), 'kept');
  assert.deepEqual(errors, []);
});
