import { createServer } from 'node:http';
import cluster from 'node:cluster';
import { parseArgs } from 'node:util';
import { createStarterApp } from '../bootstrap/app.mjs';
import { loadConfiguration } from '../config/app.mjs';
import { createSmtpSender } from '../modules/authentication/mail/AccountMail.mjs';
import { attachShardWorker, runShardPool } from '../app/Services/ShardPool.mjs';
import { createServerUsage, createUsageLedger } from '../app/Services/ServerUsage.mjs';
import { joinKeyPath, readJoinKey, readWorkerProfile, validateWorkerId } from '../config/shard-link.mjs';
import { runLinkedMain, runLinkedWorker } from '../app/Services/LinkedShards.mjs';
import { announceListener } from '../app/Services/ListenerAnnouncement.mjs';

const { values } = parseArgs({ options: { worker: { type: 'string' } } });
const workerId = values.worker === undefined ? null : validateWorkerId(values.worker);
const { port, smtpUrl, mailFrom, mode, shards, ...config } = await loadConfiguration(workerId ? {
  env: { ...process.env, WIRE_MODE: 'single', WIRE_SHARDS: '1' }, requireExisting: true,
} : {});
const deliver = smtpUrl ? createSmtpSender(smtpUrl, mailFrom) : undefined;
if (workerId) {
  const profile = await readWorkerProfile(workerId);
  await runLinkedWorker({ config, deliver, profile, key: await readJoinKey(profile.joinKeyFile) });
} else if (mode === 'main') {
  await runLinkedMain({ config: { ...config, port }, deliver, key: await readJoinKey(joinKeyPath()) });
} else if (mode === 'shard' && cluster.isPrimary) {
  const app = createStarterApp({ ...config, deliver, sharedRuntime: true });
  const workspaceName = app.workspaceName();
  app.close();
  runShardPool({ shards, port, database: config.database, workspaceName });
} else {
  const server = createServer({ requestTimeout: 60_000, headersTimeout: 15_000 });
  const meter = createServerUsage();
  meter.attach(server);
  const topology = mode === 'shard' ? attachShardWorker({ slot: Number(process.env.WIRE_CLUSTER_SLOT), shards, server, meter }) : undefined;
  const ledger = mode === 'single' ? createUsageLedger() : null;
  const requestUsage = ledger ? () => ledger.summarize([{ row: meter.snapshot(), online: true }]) : undefined;
  const app = createStarterApp({ ...config, deliver, topology, requestUsage, sharedRuntime: mode === 'shard' });
  server.on('request', app.handler());
  server.once('close', app.close);
  server.once('error', error => {
    console.error(`Could not listen: ${error.code ?? error.name}`);
    app.close(); process.exitCode = 1;
    if (process.connected) process.disconnect();
  });
  server.listen(port, '127.0.0.1', () => {
    if (mode === 'single') announceListener(server.address().port, app.workspaceName());
  });
}
