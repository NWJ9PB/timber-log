import { createServer } from 'node:http';
import { once } from 'node:events';

export async function serve(t, handler, prepare) {
  const server = createServer(handler);
  prepare?.(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return `http://127.0.0.1:${server.address().port}`;
}

export const attr = (markup, name) => markup.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
export const payload = token => JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8'));

export async function visit(base, path = '/') {
  const response = await fetch(base + path);
  const text = await response.text();
  return { response, text, cookie: response.headers.get('set-cookie')?.split(';')[0],
    snapshot: attr(text, 'wire:snapshot'), csrf: attr(text, 'wire:csrf') };
}

export function update(base, visit, components, headers = {}) {
  return fetch(base + '/_wire/update', { method: 'POST', headers: { cookie: visit.cookie,
    'content-type': 'application/json', 'x-wire-csrf': visit.csrf, ...headers },
  body: JSON.stringify({ components: components ?? [{ snapshot: visit.snapshot, updates: [], calls: [] }] }) });
}
