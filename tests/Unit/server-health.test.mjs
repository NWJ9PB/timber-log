import assert from 'node:assert/strict';
import test from 'node:test';

const load = () => import('../../app/Services/ServerHealth.mjs');

test('CPU is calculated from two counter samples and storage uses free bytes available to the app', async t => {
  const { createServerHealth } = await load();
  let now = 1000, times = { user: 20, idle: 80 };
  const health = createServerHealth({ interval: 0, now: () => now, cpu: () => [{ times }],
    ram: () => ({ total: 100, free: 40 }), disk: () => ({ bsize: 100, blocks: 10, bavail: 7 }) });
  t.after(() => health.close());
  assert.equal(health.snapshot().cpu.percent, null);
  times = { user: 45, idle: 155 }; now += 1000; health.sample();
  const data = health.snapshot();
  assert.equal(data.cpu.percent, 25);
  assert.equal(data.cpu.cores, 1);
  assert.deepEqual(data.memory, { used: 60, total: 100, percent: 60 });
  assert.deepEqual(data.disk, { used: 300, total: 1000, available: 700, percent: 30 });
  assert.equal(data.sampledAt, now);
  times = { user: 1, idle: 4 }; health.sample();
  assert.equal(health.snapshot().cpu.percent, null);
});

test('real host memory and database volume counters are readable; a failed disk probe does not invent a value', async t => {
  const { createServerHealth } = await load();
  const real = createServerHealth({ database: 'database/database.sqlite', interval: 0 });
  const missing = createServerHealth({ interval: 0, disk: () => { throw new Error('no data'); } });
  t.after(() => { real.close(); missing.close(); });
  const result = real.snapshot();
  assert.ok(result.memory.total > 0);
  assert.ok(result.disk.total >= result.disk.available && result.disk.total > 0);
  assert.ok(result.cpu.cores > 0);
  assert.equal(missing.snapshot().disk, null);
});
