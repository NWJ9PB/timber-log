import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function freshDatabase() {
  const scratch = process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'hermes', 'cache', 'scratch') : tmpdir();
  await mkdir(scratch, { recursive: true });
  const folder = await mkdtemp(join(scratch, 'wire-admin-'));
  return { filename: join(folder, 'test.sqlite'), cleanup: () => rm(folder, { recursive: true, force: true, maxRetries: 4 }) };
}
