import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { loadConfiguration } from '../../../config/app.mjs';
import { installationPath, readInstallation, validateDeployment } from '../../../config/deployment.mjs';
import { ensureMainJoinKey, readJoinKey, saveWorkerProfile, workerProfile } from '../../../config/shard-link.mjs';
import { createStarterApp } from '../../../bootstrap/app.mjs';
import { createSmtpSender } from '../../../modules/authentication/mail/AccountMail.mjs';
import { openAccounts } from '../../Models/AccountStore.mjs';
import { acceptablePassword, cleanName, hashPassword, normalizeEmail, validEmail, validName } from '../../Services/Credentials.mjs';
import { controlCall, sharedIdentity } from '../../Services/ShardLink.mjs';

const help = `Usage: npm run setup -- [--mode single|main|worker|shard] [--shards 2-8]
Standalone is the default. Main and worker modes are optional and use the same local SQLite database.
Worker profile: --mode worker --main-url http://127.0.0.1:3000 --worker-id shard-east [--join-key-file <path>]
Optional first administrator: --admin-email <email> --admin-name <name> --password-stdin
Passwords must be piped on standard input, not passed as command arguments.`;

async function readPassword(input) {
  if (input.isTTY) throw new Error('--password-stdin requires piped input; do not type a password into the command line');
  const chunks = [];
  let size = 0;
  for await (const chunk of input) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > 1024) throw new Error('Password input exceeds the allowed size');
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

export async function installApp(args, { root = process.cwd(), env = process.env, input = process.stdin, output = process.stdout } = {}) {
  const { values } = parseArgs({ args, options: {
    mode: { type: 'string' }, shards: { type: 'string' }, 'admin-email': { type: 'string' }, 'admin-name': { type: 'string' },
    'password-stdin': { type: 'boolean' }, help: { type: 'boolean' },
    'main-url': { type: 'string' }, 'worker-id': { type: 'string' }, 'join-key-file': { type: 'string' },
  } });
  if (values.help) { output.write(help + '\n'); return null; }
  const previous = await readInstallation(root);
  let mode = values.mode ?? env.WIRE_MODE ?? previous?.mode ?? 'single';
  let shards = values.shards ?? env.WIRE_SHARDS ?? (previous?.mode === mode ? previous.shards : undefined);
  let mainUrl = values['main-url'], workerId = values['worker-id'];
  if (input.isTTY && output.isTTY && !values.mode && !env.WIRE_MODE && !values['password-stdin']) {
    const rl = createInterface({ input, output });
    try {
      output.write('Workspace setup\n');
      const selected = (await rl.question(`Deployment mode (single/main/worker/shard) [${mode}]: `)).trim();
      if (selected && selected !== mode) { mode = selected; shards = undefined; }
      if (mode === 'shard' && values.shards === undefined && env.WIRE_SHARDS === undefined) {
        shards = (await rl.question(`Shard workers (2-8) [${shards ?? 2}]: `)).trim() || shards;
      }
      if (mode === 'worker') {
        mainUrl ??= (await rl.question('Main instance URL [http://127.0.0.1:3000]: ')).trim() || 'http://127.0.0.1:3000';
        workerId ??= (await rl.question('Worker ID: ')).trim();
      }
    } finally { rl.close(); }
  }
  const wantsAdmin = ['admin-email', 'admin-name', 'password-stdin'].some(flag => values[flag] !== undefined);
  if (mode === 'worker') {
    if (wantsAdmin || values.shards !== undefined) throw new Error('Worker profiles do not create accounts or start a local shard pool');
    const profile = workerProfile({ id: workerId, mainUrl, joinKeyFile: values['join-key-file'] }, root);
    const config = await loadConfiguration({ root, env: { ...env, WIRE_MODE: 'single', WIRE_SHARDS: '1' }, requireExisting: true });
    const key = await readJoinKey(profile.joinKeyFile);
    const check = await controlCall(profile.mainUrl, key, 'preflight', { id: profile.id, identity: await sharedIdentity(config) });
    if (check?.accepted !== true) throw new Error('The main instance did not accept the worker profile');
    await saveWorkerProfile(profile, root);
    output.write(`Worker profile ${profile.id} saved and connection verified against ${profile.mainUrl}.\n`);
    output.write(`Start it separately with npm start -- --worker ${profile.id}. The default deployment mode is unchanged.\n`);
    return { mode: 'worker', id: profile.id };
  }
  if (mainUrl !== undefined || workerId !== undefined || values['join-key-file'] !== undefined) throw new Error('Worker connection options require --mode worker');
  const deployment = validateDeployment({ mode, shards });
  let firstAdmin;
  if (wantsAdmin) {
    const email = values['admin-email'];
    const name = cleanName(values['admin-name']);
    if (typeof email !== 'string' || email !== normalizeEmail(email) || !validEmail(email) || !validName(name) || !values['password-stdin']) {
      throw new Error('First administrator requires a lowercase email, a name and --password-stdin');
    }
    const password = await readPassword(input);
    if (!acceptablePassword(password)) throw new Error('The first administrator password must contain 12 to 128 characters');
    firstAdmin = { email, name, hash: await hashPassword(password) };
  }
  const config = await loadConfiguration({ root, env: { ...env, WIRE_MODE: deployment.mode, WIRE_SHARDS: String(deployment.shards) } });
  const deliver = config.smtpUrl ? createSmtpSender(config.smtpUrl, config.mailFrom) : undefined;
  const app = createStarterApp({ ...config, deliver, sharedRuntime: deployment.mode !== 'single' });
  const workspaceName = app.workspaceName();
  app.close();
  const joinFile = deployment.mode === 'main' ? await ensureMainJoinKey(root) : null;
  const target = installationPath(root);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  const staged = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(staged, `${JSON.stringify({ version: 1, ...deployment }, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    if (firstAdmin) {
      const accounts = openAccounts({ filename: config.database });
      try { accounts.setupAdministrator(firstAdmin); }
      finally { accounts.close(); }
    }
    await rename(staged, target);
  } finally { await rm(staged, { force: true }); }
  const label = deployment.mode === 'shard' ? `local shard pool (${deployment.shards} workers)` : deployment.mode === 'main' ? 'main instance' : 'standalone';
  output.write(`Installation saved: ${workspaceName} · ${label}. SQLite and signing key are ready.\n`);
  if (joinFile) output.write(`Private join credential: ${joinFile}. Start the main instance before running worker setup.\n`);
  if (firstAdmin) output.write(`First administrator: ${firstAdmin.email}. Sign in and request the email verification link.\n`);
  output.write('Use npm start (or restart the existing server) to apply the deployment mode.\n');
  return deployment;
}
