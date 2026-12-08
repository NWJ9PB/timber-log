import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { Component, createLivewire, html } from '../../packages/wire-node/src/index.mjs';
import { serve, visit, update, payload } from '../Support/http.mjs';

class Transfer extends Component {
  static uploads = { asset: { maxBytes: 2048 } };
  static models = { asset: { type: 'string', nullable: true } };
  static actions = ['save', 'exportFile', 'run'];
  static rules = { asset: 'required|file' };
  state = { asset: null, name: '', count: 0 };
  async save() { await this.validate(); this.state.name = (await this.uploaded('asset')).name; }
  exportFile() { this.download('résumé.txt', Buffer.from('wire-node report')); }
  async run() {
    await this.stream('log', '<progress>', { replace: true });
    await delay(200);
    this.state.count++;
    await this.stream('log', html`<b>${'done'}</b>`);
  }
  render() { return html`<div><span>${this.state.name}</span><p wire:stream="log">${this.state.count}</p></div>`; }
}

const result = async r => (await r.json()).components[0];
const setup = async t => serve(t, createLivewire().component('transfer', Transfer).page('/', 'transfer').handler());
const sendUpload = (base, page, field = 'asset', bytes = 'notes', name = 'notes.txt') => fetch(`${base}/_wire/upload?field=${field}`, {
  method: 'POST', headers: { cookie: page.cookie, 'x-wire-csrf': page.csrf, 'x-wire-snapshot': page.snapshot,
    'x-wire-filename': encodeURIComponent(name), 'content-type': 'application/octet-stream' }, body: bytes });

test('temporary uploads can be validated and read only in the owning session, component and model', async t => {
  const base = await setup(t), page = await visit(base), other = await visit(base);
  const upload = await sendUpload(base, page);
  assert.equal(upload.status, 201);
  const { id, name } = await upload.json();
  assert.equal(name, 'notes.txt');
  assert.equal((await sendUpload(base, page, 'missing')).status, 422);
  assert.equal((await sendUpload(base, page, 'asset', 'x'.repeat(2049))).status, 413);
  const input = snapshot => [{ snapshot, updates: [['asset', id]], calls: [{ method: 'save' }] }];
  const saved = await update(base, page, input(page.snapshot)).then(result);
  assert.equal(payload(saved.snapshot).state.name, 'notes.txt');
  assert.equal((await update(base, other, input(other.snapshot))).status, 422);
  const replay = await fetch(base, { headers: { cookie: page.cookie } }).then(r => r.text());
  const sibling = replay.match(/wire:snapshot="([^"]+)"/)[1];
  assert.equal((await update(base, page, input(sibling))).status, 422);
});

test('file downloads use expiring session-bound, one-shot attachment URLs', async t => {
  const base = await setup(t), page = await visit(base), other = await visit(base);
  const { effects } = await update(base, page, [{ snapshot: page.snapshot, calls: [{ method: 'exportFile' }] }]).then(result);
  const url = base + effects.downloads[0];
  assert.equal((await fetch(url, { headers: { cookie: other.cookie } })).status, 404);
  const file = await fetch(url, { headers: { cookie: page.cookie } });
  assert.equal(file.status, 200);
  assert.match(file.headers.get('content-disposition'), /attachment;.*r%C3%A9sum%C3%A9.txt/);
  assert.equal(await file.text(), 'wire-node report');
  assert.equal((await fetch(url, { headers: { cookie: page.cookie } })).status, 404);
});

test('NDJSON sends escaped stream chunks ahead of the final component snapshot', async t => {
  const base = await setup(t), page = await visit(base);
  const response = await update(base, page, [{ snapshot: page.snapshot, calls: [{ method: 'run' }] }], { accept: 'application/x-ndjson' });
  assert.match(response.headers.get('content-type'), /^application\/x-ndjson/);
  const chunks = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(chunks.map(chunk => chunk.type), ['stream', 'stream', 'result']);
  assert.equal(chunks[0].html, '&lt;progress&gt;');
  assert.equal(chunks[1].html, '<b>done</b>');
  assert.equal(payload(chunks.at(-1).components[0].snapshot).state.count, 1);
});
