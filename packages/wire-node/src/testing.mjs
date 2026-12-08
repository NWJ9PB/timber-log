import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { parseFragment } from 'parse5';
import { get } from './protocol.mjs';

function componentAttributes(markup, name) {
  const queue = [...parseFragment(markup).childNodes];
  while (queue.length) {
    const el = queue.pop();
    const attrs = Object.fromEntries((el.attrs ?? []).map(({ name, value }) => [name, value]));
    if (attrs['wire:snapshot'] && (!name || attrs['wire:name'] === name)) return attrs;
    if (el.childNodes) queue.push(...[...el.childNodes].reverse());
  }
  throw new Error('Component was not rendered');
}

export async function testComponent(app, { path = '/', name, headers = {} } = {}) {
  const server = createServer(app.handler());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = () => new Promise((resolve, reject) => {
    if (!server.listening) return resolve();
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
  try {
    const response = await fetch(base + path, { headers, redirect: 'manual' });
    if (!response.ok) throw new Error(`Component mount returned ${response.status}`);
    let markup = await response.text();
    const attrs = componentAttributes(markup, name);
    const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    let snapshot = attrs['wire:snapshot'];
    const decode = () => JSON.parse(Buffer.from(snapshot.split('.')[0], 'base64url').toString('utf8'));
    const client = {
      close,
      get html() { return markup; },
      get state() { return decode().state; },
      get errors() { return decode().errors; },
      async update(updates = [], calls = []) {
        const response = await fetch(`${base}${app.prefix}/update`, { method: 'POST', headers: { ...headers, cookie,
          'x-wire-csrf': attrs['wire:csrf'], 'content-type': 'application/json' }, body: JSON.stringify({ components: [{ snapshot, updates, calls }] }) });
        const body = await response.json();
        const result = body.components?.[0];
        if (!response.ok || result?.error || !result) throw new Error(result?.error?.message ?? body.error?.message ?? `HTTP ${response.status}`);
        snapshot = result.snapshot;
        if (result.html != null) markup = result.html;
        return result;
      },
      set(path, value) { return client.update([[path, value]]); },
      call(method, ...args) { return client.update([], [{ method, args }]); },
      dispatch(event, detail = {}) { return client.call('$event', event, detail); },
      assertState(path, expected) { assert.deepEqual(get(client.state, path), expected); return client; },
      assertSee(text) { assert.ok(markup.includes(text), `Component did not render ${text}`); return client; },
      assertHasError(path) { assert.ok(client.errors[path]?.length, `Expected validation error on ${path}`); return client; },
      assertNoErrors() { assert.deepEqual(client.errors, {}); return client; },
    };
    return client;
  } catch (error) { await close(); throw error; }
}
