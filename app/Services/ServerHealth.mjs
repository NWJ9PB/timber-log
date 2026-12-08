import { cpus, freemem, totalmem } from 'node:os';
import { statfsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const percent = (used, total) => Math.round(1000 * used / total) / 10;

function cpuTotals(entries) {
  if (!entries.length) return null;
  let total = 0, idle = 0;
  for (const { times } of entries) {
    total += Object.values(times).reduce((sum, time) => sum + time, 0);
    idle += times.idle;
  }
  return Number.isFinite(total) && Number.isFinite(idle) ? { total, idle, cores: entries.length } : null;
}

function capacity(total, free) {
  if (!Number.isFinite(total) || !Number.isFinite(free) || total <= 0 || free < 0 || free > total) return null;
  const used = total - free;
  return { used, total, percent: percent(used, total) };
}

export function createServerHealth({ database = ':memory:', interval = 2000, now = Date.now, cpu = cpus,
  ram = () => ({ total: totalmem(), free: freemem() }), disk = statfsSync, topology, requestUsage } = {}) {
  const volume = database === ':memory:' ? process.cwd() : dirname(resolve(database));
  let previous, current;
  function sample() {
    let counters = null, memory = null, storage = null;
    try { counters = cpuTotals(cpu()); } catch { /* Unavailable on this host. */ }
    try { const { total, free } = ram(); memory = capacity(total, free); } catch { /* Unavailable on this host. */ }
    try {
      const { bsize, blocks, bavail } = disk(volume);
      const available = bsize * bavail;
      const usage = capacity(bsize * blocks, available);
      if (usage) storage = { ...usage, available };
    } catch { /* Unavailable on this volume. */ }
    const dt = counters && previous ? counters.total - previous.total : 0;
    const di = counters && previous ? counters.idle - previous.idle : -1;
    const load = counters && previous?.cores === counters.cores && dt > 0 && di >= 0 && di <= dt ? percent(dt - di, dt) : null;
    previous = counters;
    current = { sampledAt: now(), cpu: { cores: counters?.cores ?? null, percent: load }, memory, disk: storage };
  }
  sample();
  const timer = interval > 0 ? setInterval(sample, interval) : null;
  timer?.unref();
  return {
    sample,
    snapshot() {
      const runtime = topology?.() ?? { mode: 'single', current: null, shards: [] };
      const usage = runtime.mode === 'shard' ? runtime.usage ?? null : requestUsage?.() ?? null;
      return { ...current, process: { rss: process.memoryUsage.rss(), uptime: Math.floor(process.uptime()) }, runtime, usage };
    },
    close() { clearInterval(timer); },
  };
}
