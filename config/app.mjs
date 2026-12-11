import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { databasePaths } from './database.mjs';
import { loadDeployment } from './deployment.mjs';
import { appModuleCatalog } from '../modules/index.mjs';
import { addModuleFields } from '../app/Services/ModuleCatalog.mjs';

export function signingPaths({ root = process.cwd() } = {}) {
  const canonical = resolve(root, 'storage/framework/.wire-secret');
  const legacy = resolve(root, 'data/.wire-secret');
  return { canonical, legacy, filename: existsSync(canonical) || !existsSync(legacy) ? canonical : legacy };
}

async function localKey(filename) {
  try { return await readFile(filename); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(dirname(filename), { recursive: true, mode: 0o700 });
  try { await writeFile(filename, randomBytes(32), { mode: 0o600, flag: 'wx' }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  return readFile(filename);
}

export async function loadConfiguration({ root = process.cwd(), env = process.env, requireExisting = false, moduleCatalog = appModuleCatalog } = {}) {
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be an integer from 0 through 65535');
  const production = env.NODE_ENV === 'production';
  if (production && !env.WIRE_SECRET) throw new Error('Set WIRE_SECRET in production');
  const deployment = await loadDeployment({ root, env });
  const database = databasePaths({ root, env }).filename;
  const keyfile = signingPaths({ root }).filename;
  if (requireExisting && !(await stat(database).catch(() => null))?.isFile()) throw new Error('Worker setup needs the main instance’s existing SQLite database');
  const secret = env.WIRE_SECRET ?? (requireExisting ? await readFile(keyfile).catch(() => {
    throw new Error('Worker setup needs the main instance’s existing signing key');
  }) : await localKey(keyfile));
  if (!requireExisting) await mkdir(dirname(database), { recursive: true, mode: 0o700 });
  const settings = { ...deployment, port, production, database, secret, origin: env.PUBLIC_ORIGIN, smtpUrl: env.SMTP_URL, mailFrom: env.MAIL_FROM };
  return addModuleFields(settings, moduleCatalog.build('configuration', env), 'configuration');
}

export function configuredDelivery({ smtpUrl, mailFrom }, moduleCatalog = appModuleCatalog) {
  if (!smtpUrl) return undefined;
  const { smtpSender } = moduleCatalog.build('providers');
  if (typeof smtpSender !== 'function') throw new Error('The Authentication SMTP provider is required');
  return smtpSender(smtpUrl, mailFrom);
}
