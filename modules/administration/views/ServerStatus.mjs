import { html } from '../../../packages/wire-node/src/index.mjs';
import { serverUsageReport } from './ServerUsageReport.mjs';

const bytes = value => Number.isFinite(value) ? `${new Intl.NumberFormat('en', { maximumFractionDigits: 1 }).format(value / 1024 ** 3)} GiB` : '—';
const number = value => new Intl.NumberFormat('en', { maximumFractionDigits: 1 }).format(value);
const uptime = seconds => !Number.isFinite(seconds) ? '—' : seconds >= 3600 ? `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
const time = value => Number.isFinite(value) ? new Date(value).toISOString() : null;

function meter(label, percent, detail, fallback = 'Unavailable') {
  return html`<article class="health-meter"><h3>${label}</h3><strong>${percent == null ? fallback : `${number(percent)}%`}</strong>
    ${percent == null ? '' : html`<progress aria-label="${label}" max="100" value="${percent}"></progress>`}<p class="muted">${detail}</p></article>`;
}

const labels = { starting: 'Starting', online: 'Online', unresponsive: 'Unresponsive', restarting: 'Restarting', stopped: 'Stopped' };

export function serverStatus(status) {
  const { sampledAt, cpu, memory, disk, runtime, process, usage } = status;
  const shardMode = runtime.mode === 'shard';
  return html`<section class="admin-card server-health" wire:poll.5s="$refresh" aria-labelledby="server-status" data-runtime-mode="${runtime.mode}" data-current-shard="${runtime.current}">
    <header class="health-heading"><div><h2 id="server-status">Server status</h2><p class="muted">Host measurements refresh every 5 seconds while this page is visible.</p></div>
      <span class="tag ${shardMode ? 'admin' : ''}">${shardMode ? 'Shard mode' : 'Single process'}</span></header>
    <div class="health-grid">
      ${meter('CPU usage', cpu.percent, cpu.cores ? `${cpu.cores} logical processors · sample delta` : 'Host CPU counters', cpu.cores ? 'Sampling…' : 'Unavailable')}
      ${meter('Memory usage', memory?.percent, memory ? `${bytes(memory.used)} of ${bytes(memory.total)} host RAM` : 'Host memory counters')}
      ${meter('Disk usage', disk?.percent, disk ? `${bytes(disk.available)} available of ${bytes(disk.total)} on the database volume` : 'Database volume unavailable')}
    </div>
    <p class="muted">Sample: <time datetime="${time(sampledAt)}">${time(sampledAt)}</time> · Serving process: ${bytes(process.rss)} RSS · Uptime ${uptime(process.uptime)}</p>
    ${shardMode ? html`<div class="shard-status"><h3>Shard instances</h3><div class="table-scroll" tabindex="0" role="region" aria-label="Shard instances table"><table class="admin-table">
      <thead><tr><th scope="col">Instance</th><th scope="col">Status</th><th scope="col">PID</th><th scope="col">Uptime</th><th scope="col">RSS</th><th scope="col">CPU (one core)</th><th scope="col">Requests</th><th scope="col">Active requests</th><th scope="col">Last heartbeat (UTC)</th></tr></thead>
      <tbody>${runtime.shards.map(shard => html`<tr wire:key="${shard.id}" data-shard-id="${shard.id}" data-shard-status="${shard.status}" data-shard-pid="${shard.pid}">
        <td>${shard.id}${shard.id === runtime.current ? ' (serving this page)' : ''}</td>
        <td><span class="tag ${shard.status === 'online' ? 'active' : shard.status === 'unresponsive' ? 'suspended' : ''}">${labels[shard.status] ?? 'Unknown'}</span></td>
        <td>${shard.pid ?? '—'}</td><td>${uptime(shard.uptime)}</td><td>${bytes(shard.rss)}</td>
        <td>${shard.cpu == null ? '—' : `${number(shard.cpu)}%`}</td><td>${shard.requests ?? '—'}</td><td>${shard.active ?? '—'}</td>
        <td>${time(shard.heartbeatAt) ? html`<time datetime="${time(shard.heartbeatAt)}">${time(shard.heartbeatAt)}</time>` : '—'}</td></tr>`)}</tbody>
      </table></div></div>` : ''}
    ${serverUsageReport(usage, shardMode)}
    </section>`;
}
