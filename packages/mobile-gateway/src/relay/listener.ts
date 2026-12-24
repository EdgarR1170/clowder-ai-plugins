import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import type { Socket } from 'node:net';
import { IDLE_KEEP_ALIVE_MS } from '../constants.js';
import { guard, type Logger } from '../state/schedule.js';
import { ensureRelayCertificate } from '../tls/cert-store.js';

export interface RelayListener {
  /** The loopback port the relay's connections are handed to. */
  readonly port: number;
  /** SHA-256 of the relay certificate (DER, lowercase hex): what phones pin on the relay line. */
  readonly fingerprint: string;
  close(): Promise<void>;
}

/**
 * The gateway as the relay line reaches it: the same routes and device keys as every other way in, on a port that
 * only listens on this Mac, behind the relay certificate. Someone who knocks on the relay server's public port and
 * gets as far as a TLS handshake sees that certificate, which names nothing: not this Mac, not its addresses.
 */
export async function openRelayListener(
  dataPath: string,
  handle: (req: IncomingMessage, res: ServerResponse) => unknown,
  log: Logger,
): Promise<RelayListener> {
  const cert = await ensureRelayCertificate(dataPath);
  const sockets = new Set<Socket>();
  const server = createServer({ key: cert.key, cert: cert.cert }, (req, res) => {
    guard(log, 'request', () => handle(req, res));
  });
  server.keepAliveTimeout = IDLE_KEEP_ALIVE_MS;
  server.headersTimeout = IDLE_KEEP_ALIVE_MS + 5_000;
  server.on('connection', (s: Socket) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
    s.on('error', () => {});
  });
  server.on('tlsClientError', () => {});
  server.on('clientError', (_err, s) => s.destroy());
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const port = (server.address() as { port: number }).port;
  return {
    port,
    fingerprint: cert.fingerprint,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const s of sockets) s.destroy();
      }),
  };
}
