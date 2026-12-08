import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';

const load = () => import('../../app/Services/ServerUsage.mjs');

test('the observer measures real HTTP traffic without consuming request bodies or counting an aborted response twice', async t => {
  const { createServerUsage } = await load();
  let endHanging;
  const hangingClosed = new Promise(resolve => { endHanging = resolve; });
  const server = createServer(async (req, res) => {
    if (req.url === '/hang') {
      res.once('close', endHanging);
      res.writeHead(200); res.write('partial');
      return;
    }
    if (req.url === '/fail') { res.writeHead(503); res.end('error'); return; }
    const body = [];
    for await (const chunk of req) body.push(chunk);
    res.end(Buffer.concat(body));
  });
  const usage = createServerUsage();
  usage.attach(server);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const payload = 'request body '.repeat(90);
  const response = await fetch(base, { method: 'POST', body: payload });
  assert.equal(await response.text(), payload);
  assert.equal((await fetch(base + '/fail')).status, 503);
  const abort = new AbortController();
  const hanging = await fetch(base + '/hang', { signal: abort.signal });
  assert.equal(new TextDecoder().decode((await hanging.body.getReader().read()).value), 'partial');
  assert.equal(usage.snapshot().active, 1);
  abort.abort(); await hangingClosed;
  const result = usage.snapshot();
  assert.equal(result.active, 0);
  assert.equal(result.totals.requests, 3);
  assert.equal(result.totals.completed, 2);
  assert.equal(result.totals.aborted, 1);
  assert.equal(result.totals.serverErrors, 1);
  assert.ok(result.totals.rxBytes > Buffer.byteLength(payload));
  assert.ok(result.totals.txBytes > Buffer.byteLength(payload));
});

test('the pool retains its observed totals across a worker replacement while minute history expires', async () => {
  const { createUsageLedger } = await load();
  const ledger = createUsageLedger();
  const departed = { active: 5, rss: 20, cpu: 50, totals: { requests: 4, completed: 3, aborted: 1, serverErrors: 1, rxBytes: 4, txBytes: 10 },
    buckets: [[99, 3, 1, 120]] };
  const online = { active: 1, rss: 30, cpu: 10, totals: { requests: 2, completed: 2, aborted: 0, serverErrors: 0, rxBytes: 3, txBytes: 20 },
    buckets: [[100, 2, 0, 80]] };
  ledger.retire(departed, 100000);
  const sample = ledger.summarize([{ row: online, online: true }], 100000);
  assert.deepEqual(sample.totals, { requests: 6, completed: 5, aborted: 1, serverErrors: 1, rxBytes: 7, txBytes: 30 });
  assert.equal(sample.active, 1);
  assert.equal(sample.rss, 30);
  assert.equal(sample.cpu, 10);
  assert.equal(sample.lastMinute.completed, 5);
  assert.equal(sample.lastMinute.serverErrors, 1);
  assert.equal(sample.lastMinute.meanMs, 40);
  assert.equal(sample.lastMinute.points.at(-1), 2);
  assert.equal(sample.lastMinute.points.length, 60);
  const later = ledger.summarize([{ row: online, online: false }], 161000);
  assert.deepEqual(later.totals, sample.totals);
  assert.equal(later.activity, false);
  assert.equal(later.lastMinute.completed, 0);
  assert.equal(later.lastMinute.meanMs, null);
});
