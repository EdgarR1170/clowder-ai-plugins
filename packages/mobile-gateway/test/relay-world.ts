// Shared by the relay tests: the real forwarder (python3) stands in for the relay server, started the way its
// forced command starts it but listening on loopback only, with short timers. ssh itself is not run: the fake
// spawn ignores ssh's arguments and starts the forwarder with the session's stdin/stdout as its own.
import { spawn, type ChildProcess } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { createServer as netServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import { FORWARDER_PY } from '../src/relay/forwarder.ts';

export const FAST = ['--bind', '127.0.0.1', '--report-s', '0.2', '--handshake-s', '1'];

export async function freePort(): Promise<number> {
  const s = netServer();
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
  const port = (s.address() as { port: number }).port;
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return port;
}

/** Writes the forwarder (or a changed copy of it) to `dir`, as it would be installed on the server. */
export async function installForwarder(dir: string, script: string = FORWARDER_PY): Promise<string> {
  const file = join(dir, 'forwarder.py');
  await writeFile(file, script, { mode: 0o644 });
  return file;
}

export function runForwarder(file: string, port: number, sni: string): ChildProcess {
  return spawn('/usr/bin/python3', ['-I', '-u', file, String(port), sni, ...FAST], { stdio: ['pipe', 'pipe', 'pipe'] });
}

/** What the gateway spawns as ssh: here the forwarder itself. */
export function sshStandIn(file: string, port: number, sni: string, children: ChildProcess[]) {
  return (_command: string, _args: readonly string[]) => {
    const child = runForwarder(file, port, sni);
    children.push(child);
    return child;
  };
}

/** A phone opening a TLS connection to the relay's public port; no name is sent when `servername` is omitted. */
export function phone(port: number, servername?: string): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    const socket = tlsConnect({ host: '127.0.0.1', port, rejectUnauthorized: false, ...(servername && { servername }) }, () => resolve(socket));
    socket.once('error', reject);
  });
}

export function closedWithoutData(socket: Socket): Promise<number> {
  return new Promise((resolve) => {
    let bytes = 0;
    socket.on('data', (d: Buffer) => (bytes += d.length));
    socket.on('error', () => {});
    socket.on('close', () => resolve(bytes));
  });
}

export function nextData(socket: Socket): Promise<string> {
  return new Promise((resolve) => socket.once('data', (d: Buffer) => resolve(d.toString())));
}
