import { execFile } from 'node:child_process';
import { chmod, mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export interface RelayKey {
  /** The private key file; only the gateway's ssh reads it. Never printed or logged. */
  readonly path: string;
  /** The `ssh-ed25519 …` public half, for the server's authorized_keys line. */
  readonly publicKey: string;
}

export function relayKeyPath(dataPath: string): string {
  return join(dataPath, 'relay', 'id_ed25519');
}

/**
 * The relay's own login key, made on first use in the plugin's data directory (folder 700, key 600). It is used
 * for nothing but the relay; the server's line for it allows only the forwarder (see authorizedKeysLine).
 */
export async function ensureRelayKey(dataPath: string, keygen = '/usr/bin/ssh-keygen'): Promise<RelayKey> {
  const path = relayKeyPath(dataPath);
  const exists = await stat(path).then(
    () => true,
    () => false,
  );
  if (!exists) {
    await mkdir(join(dataPath, 'relay'), { recursive: true, mode: 0o700 });
    await run(keygen, ['-q', '-t', 'ed25519', '-N', '', '-C', 'cat-cafe phone relay', '-f', path]);
  }
  await chmod(join(dataPath, 'relay'), 0o700);
  await chmod(path, 0o600);
  return { path, publicKey: (await readFile(`${path}.pub`, 'utf8')).trim() };
}

/** The public half only, when the key already exists; null otherwise (nothing is made). */
export async function existingRelayPublicKey(dataPath: string): Promise<string | null> {
  return readFile(`${relayKeyPath(dataPath)}.pub`, 'utf8').then(
    (text) => text.trim(),
    () => null,
  );
}
