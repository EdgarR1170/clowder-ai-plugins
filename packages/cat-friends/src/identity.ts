import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fromB64u, Identity } from './protocol/keys.ts';

export async function loadIdentity(dataPath: string): Promise<Identity> {
  const file = join(dataPath, 'identity.key');
  try {
    return new Identity(fromB64u(await readFile(file, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const identity = Identity.generate();
  await mkdir(dataPath, { recursive: true });
  await writeFile(file, identity.exportSecret(), { mode: 0o600, flag: 'wx' });
  return identity;
}
