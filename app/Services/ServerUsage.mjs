const windowSeconds = 60;
const cumulative = ['requests', 'completed', 'aborted', 'serverErrors', 'rxBytes', 'txBytes'];
const zeroTotals = () => Object.fromEntries(cumulative.map(key => [key, 0]));
const second = time => Math.floor(time / 1000);
const nonnegative = value => Number.isFinite(value) && value >= 0;
const count = value => Number.isSafeInteger(value) && value >= 0;

export function createServerUsage({ clock = Date.now, time = () => performance.now(), cpuUsage = process.cpuUsage, rss = process.memoryUsage.rss } = {}) {
  const servers = new WeakSet();
  const sockets = new Set();
  const totals = zeroTotals();
  const ring = new Array(windowSeconds);
  let active = 0;
  let previousCpu = cpuUsage(), previousTime = time();
  function onConnection(socket) {
    sockets.add(socket);
    socket.once('close', () => {
      totals.rxBytes += socket.bytesRead;
      totals.txBytes += socket.bytesWritten;
      sockets.delete(socket);
    });
  }
  function onRequest(_request, response) {
    const started = time();
    totals.requests++; active++;
    const abort = () => { active--; totals.aborted++; response.removeListener('finish', finish); };
    const finish = () => {
      response.removeListener('close', abort);
      active--; totals.completed++;
      const failed = response.statusCode >= 500 ? 1 : 0;
      totals.serverErrors += failed;
      const stamp = second(clock());
      const index = stamp % windowSeconds;
      const bucket = ring[index]?.[0] === stamp ? ring[index] : (ring[index] = [stamp, 0, 0, 0]);
      bucket[1]++; bucket[2] += failed; bucket[3] += Math.max(0, time() - started);
    };
    response.once('finish', finish);
    response.once('close', abort);
  }
  return {
    attach(server) {
      if (servers.has(server)) throw new Error('Usage meter is already attached to this server');
      servers.add(server);
      server.on('connection', onConnection);
      server.prependListener('request', onRequest);
    },
    snapshot() {
      const currentTotals = { ...totals };
      for (const socket of sockets) {
        currentTotals.rxBytes += socket.bytesRead;
        currentTotals.txBytes += socket.bytesWritten;
      }
      const tick = time(), currentCpu = cpuUsage(), elapsed = tick - previousTime;
      const cpuDelta = currentCpu.user + currentCpu.system - previousCpu.user - previousCpu.system;
      const cpu = elapsed > 0 && nonnegative(cpuDelta) ? cpuDelta / elapsed / 10 : null;
      previousCpu = currentCpu; previousTime = tick;
      const end = second(clock());
      return { active, rss: rss(), cpu, totals: currentTotals,
        buckets: ring.filter(bucket => bucket[0] > end - windowSeconds && bucket[0] <= end).map(bucket => [...bucket]) };
    },
  };
}

export function validUsageSample(sample) {
  return !!sample && count(sample.active) && count(sample.rss) && (sample.cpu === null || nonnegative(sample.cpu)) &&
    cumulative.every(key => count(sample.totals?.[key])) && Array.isArray(sample.buckets) && sample.buckets.length <= windowSeconds &&
    sample.buckets.every(bucket => Array.isArray(bucket) && bucket.length === 4 && count(bucket[0]) && count(bucket[1]) &&
      count(bucket[2]) && bucket[2] <= bucket[1] && nonnegative(bucket[3]));
}

function addTotals(output, values) { for (const key of cumulative) output[key] += values[key]; }
function addBuckets(output, buckets, end) {
  for (const [time, completed, failures, elapsed] of buckets) {
    if (time <= end - windowSeconds || time > end) continue;
    const row = output.get(time) ?? [time, 0, 0, 0];
    row[1] += completed; row[2] += failures; row[3] += elapsed;
    output.set(time, row);
  }
}

export function createUsageLedger() {
  const retiredTotals = zeroTotals();
  const retiredBuckets = new Map();
  return {
    retire(sample, at = Date.now()) {
      if (!sample) return;
      const end = second(at);
      for (const stamp of retiredBuckets.keys()) if (stamp <= end - windowSeconds || stamp > end) retiredBuckets.delete(stamp);
      addTotals(retiredTotals, sample.totals);
      addBuckets(retiredBuckets, sample.buckets, end);
    },
    summarize(workers, at = Date.now()) {
      const totals = { ...retiredTotals }, recent = new Map();
      const end = second(at);
      addBuckets(recent, retiredBuckets.values(), end);
      let active = 0, rss = 0, cpu = 0, hasCpu = true, activity = false;
      for (const { row, online } of workers) {
        if (!row) continue;
        addTotals(totals, row.totals);
        addBuckets(recent, row.buckets, end);
        if (!online) continue;
        activity = true; active += row.active; rss += row.rss;
        if (row.cpu === null) hasCpu = false;
        else cpu += row.cpu;
      }
      let completed = 0, serverErrors = 0, duration = 0;
      for (const [_, responses, failures, elapsed] of recent.values()) {
        completed += responses; serverErrors += failures; duration += elapsed;
      }
      const points = Array.from({ length: windowSeconds }, (_, index) => recent.get(end - windowSeconds + index + 1)?.[1] ?? 0);
      return { totals, activity, active: activity ? active : null, rss: activity ? rss : null, cpu: activity && hasCpu ? cpu : null,
        lastMinute: { completed, serverErrors, meanMs: completed ? duration / completed : null,
          perSecond: completed / windowSeconds, points }, sampledAt: at };
    },
  };
}
