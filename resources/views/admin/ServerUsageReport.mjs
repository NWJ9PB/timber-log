import { html } from '../../../packages/wire-node/src/index.mjs';

const amount = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
const fmt = value => value == null ? '—' : amount.format(value);
function size(bytes) {
  if (bytes == null) return '—';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) { bytes /= 1024; unit++; }
  return `${fmt(bytes)} ${units[unit]}`;
}
const tile = (name, value, help) => html`<article class="health-meter"><h3>${name}</h3><strong>${value}</strong><p class="muted">${help}</p></article>`;
function chart(values) {
  const scale = Math.max(1, ...values);
  return html`<figure class="usage-chart"><figcaption>Completed responses per second · last 60 seconds</figcaption>
    <svg viewBox="0 0 300 36" preserveAspectRatio="none" role="img" aria-label="Completed responses in the last 60 seconds">
    <path d="M0 35.5H300" class="usage-chart-baseline"></path>${values.map((n, index) => {
      const height = n ? Math.max(1, n * 34 / scale) : 0;
      return html`<rect x="${index * 5}" y="${35 - height}" width="4" height="${height}"></rect>`;
    })}</svg></figure>`;
}

export function serverUsageReport(usage, shardMode) {
  if (!usage) return html`<section class="server-usage" aria-labelledby="server-usage-heading"><h3 id="server-usage-heading">Server usage</h3><p class="muted">${shardMode ? 'Waiting for worker measurements.' : 'The HTTP listener has not supplied usage measurements.'}</p></section>`;
  const { totals, lastMinute, cpu, rss, active } = usage;
  return html`<section class="server-usage" aria-labelledby="server-usage-heading" data-usage-requests="${totals.requests}" data-usage-rx="${totals.rxBytes}" data-usage-tx="${totals.txBytes}">
    <header class="health-heading"><div><h3 id="server-usage-heading">Server usage</h3><p class="muted">${usage.scope === 'main-listener' ? 'HTTP traffic measured at the main listener; CPU and RSS include connected workers.' : shardMode ? 'Combined across shards, as last reported.' : 'Traffic observed by this application listener.'} Totals reset when the server restarts.</p></div>
      <span class="tag active">${fmt(active)} active requests</span></header>
    <div class="health-grid">
      ${tile('Requests received', fmt(totals.requests), `${fmt(totals.completed)} completed · ${fmt(totals.aborted)} interrupted since startup`)}
      ${tile('Completed requests/s', fmt(lastMinute.perSecond), 'Average over the last minute')}
      ${tile('Mean response time', lastMinute.meanMs == null ? '—' : `${fmt(lastMinute.meanMs)} ms`, 'Completed responses in the last minute')}
      ${tile('Server errors (5xx)', fmt(lastMinute.serverErrors), `${fmt(totals.serverErrors)} since startup`)}
      ${tile('HTTP traffic received', size(totals.rxBytes), 'Inbound bytes since startup')}
      ${tile('HTTP traffic sent', size(totals.txBytes), 'Outbound bytes since startup')}
      ${tile('Application CPU', cpu == null ? '—' : `${fmt(cpu)}%`, 'Percentage of one logical core; can exceed 100%')}
      ${tile('Application memory', size(rss), shardMode ? 'Combined responsive worker RSS' : 'Process resident memory (RSS)')}
    </div>${chart(lastMinute.points)}
    <p class="muted">Traffic counts socket bytes, including HTTP headers and bodies, not whole-host network usage.</p>
    </section>`;
}
