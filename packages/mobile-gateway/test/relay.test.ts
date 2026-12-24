// The relay line (F124 709), end to end: a phone-like TLS client → the real forwarder (python3, the file that is
// installed on the relay server) → the session's stdin/stdout → MuxBridge → a TLS server holding the relay
// certificate, as the gateway's relay listener does. Everything listens on loopback here.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { X509Certificate, createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { connect as netConnect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { connect as tlsConnect, createServer as tlsServer, type TLSSocket } from 'node:tls';
import { FORWARDER_PY, FORWARDER_VERSION, sniFor } from '../src/relay/forwarder.ts';
import { SshRelay, UNPINNED_SENTINEL } from '../src/relay/ssh-relay.ts';
import { ensureRelayCertificate } from '../src/tls/cert-store.ts';
import { until } from './https-client.ts';
import { closedWithoutData, freePort, installForwarder, nextData, phone, runForwarder, sshStandIn } from './relay-world.ts';

/** More than every socket buffer on the way can hold, so only flow control explains a flood that stops. */
const FLOOD = 32 * 1024 * 1024;

async function world(t: TestContext, relayHost = 'relay.example.test', script?: string) {
  const dir = await mkdtemp(join(tmpdir(), 'mg-relay-'));
  const cert = await ensureRelayCertificate(dir);
  const file = await installForwarder(dir, script);
  let reached = 0;
  const floods: Array<{ written: boolean }> = [];
  const sockets = new Set<TLSSocket>();
  // Echoes what it gets; `flood` asks for FLOOD bytes instead.
  const gateway = tlsServer({ key: cert.key, cert: cert.cert }, (socket) => {
    reached += 1;
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('data', (d: Buffer) => {
      if (d.toString() !== 'flood') return void socket.write(d);
      const flood = { written: false };
      floods.push(flood);
      socket.write(Buffer.alloc(FLOOD, 7), () => (flood.written = true));
    });
  });
  await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  const gatewayPort = (gateway.address() as { port: number }).port;
  const port = await freePort();
  const logs: Array<{ message: string; fields?: Record<string, unknown> }> = [];
  const children: ChildProcess[] = [];
  const relay = new SshRelay({
    config: { address: { host: relayHost, port }, ssh: 'relay@example.invalid' },
    gatewayPort,
    keyPath: join(dir, 'unused-key'),
    log: (_level, message, fields) => logs.push({ message, ...(fields && { fields }) }),
    spawn: sshStandIn(file, port, sniFor(relayHost), children),
    backoffMs: [50],
  });
  relay.start();
  t.after(async () => {
    await relay.stop();
    // A failed test can leave the gateway mid-write; close() alone would wait for it forever.
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });
  await until(() => relay.status().state === 'up', 8000);
  return { relay, port, cert, logs, children, floods, reached: () => reached };
}

const fingerprintOf = (socket: TLSSocket) => createHash('sha256').update(socket.getPeerX509Certificate()!.raw).digest('hex');

test('a phone reaches the gateway over the relay and back; the certificate it meets there names nothing', async (t) => {
  const w = await world(t);
  const socket = await phone(w.port, 'relay.example.test');
  assert.equal(fingerprintOf(socket), w.cert.fingerprint, 'TLS runs end to end with the gateway’s relay listener');
  const seen = new X509Certificate(w.cert.cert);
  assert.match(seen.subject, /^CN=[0-9a-f]{16}$/, 'a random name, not this Mac’s');
  assert.equal(seen.subjectAltName, undefined, 'no host names, no addresses');
  const echoed = nextData(socket);
  socket.write('ping over the relay');
  assert.equal(await echoed, 'ping over the relay');
  socket.end();
  assert.equal(w.reached(), 1);
  assert.equal(w.relay.status().message, null, `no warning while up: ${w.relay.status().message}`);
  const up = w.logs.find((l) => l.message === 'mobile gateway: relay up')?.fields;
  assert.deepEqual([up?.version, up?.sameProgram, up?.sni], [FORWARDER_VERSION, true, true]);
});

test('plain bytes, a wrong name, silence and one connection too many are turned away at the server and only counted', async (t) => {
  const w = await world(t);
  const plain = netConnect(w.port, '127.0.0.1');
  plain.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n');
  assert.equal(await closedWithoutData(plain), 0);

  const wrongName = tlsConnect({ host: '127.0.0.1', port: w.port, servername: 'scanner.example', rejectUnauthorized: false });
  assert.equal(await closedWithoutData(wrongName), 0, 'no certificate for a stranger');

  const silent = netConnect(w.port, '127.0.0.1');
  const started = Date.now();
  assert.equal(await closedWithoutData(silent), 0);
  assert.ok(Date.now() - started >= 900, 'a client that sends nothing is closed when its handshake time runs out');

  const held: Socket[] = [];
  for (let i = 0; i < 16; i += 1) {
    const s = netConnect(w.port, '127.0.0.1');
    s.on('error', () => {});
    held.push(s);
  }
  await Promise.all(held.map((s) => new Promise((resolve) => s.once('connect', resolve))));
  await new Promise((r) => setTimeout(r, 100));
  const extra = netConnect(w.port, '127.0.0.1');
  const extraStarted = Date.now();
  assert.equal(await closedWithoutData(extra), 0);
  assert.ok(Date.now() - extraStarted < 900, 'the 17th connection from one address is closed at once, not after the handshake time');
  held.forEach((s) => s.destroy());

  assert.equal(w.reached(), 0, 'nothing that was turned away reached the gateway');
  await until(() => {
    const last = w.logs.filter((l) => l.message === 'mobile gateway: relay turned away').at(-1)?.fields;
    return !!last && last.not_tls === 1 && last.bad_sni === 1 && Number(last.slow) >= 1 && last.limit === 1;
  }, 5000);
  assert.ok(!JSON.stringify(w.logs).includes('GET /'), 'what a turned-away client sent is not logged');
});

test('with an IP address as the relay (no name to check) a TLS connection without SNI is let through', async (t) => {
  const w = await world(t, '127.0.0.1');
  const socket = await phone(w.port);
  const echoed = nextData(socket);
  socket.write('no name');
  assert.equal(await echoed, 'no name');
  socket.end();
});

test('one connection that stops reading holds up only itself: another still answers, and the flood stops at the gateway', async (t) => {
  const w = await world(t);
  const stalled = await phone(w.port, 'relay.example.test');
  stalled.pause();
  stalled.write('flood');
  await until(() => w.floods.length === 1, 3000);
  await new Promise((r) => setTimeout(r, 1000));

  const other = await phone(w.port, 'relay.example.test');
  const echoed = nextData(other);
  other.write('still here');
  const answer = await Promise.race([echoed, new Promise<string>((resolve) => setTimeout(() => resolve('timed out'), 3000))]);
  assert.equal(answer, 'still here');
  other.end();
  assert.equal(w.floods[0]!.written, false, 'the gateway is still holding most of the flood: nothing on the way buffered it all');

  let got = 0;
  stalled.on('data', (d: Buffer) => (got += d.length));
  stalled.resume();
  await until(() => got === FLOOD, 30_000);
  assert.equal(w.floods[0]!.written, true);
  stalled.destroy();
});

test('a dropped session comes back by itself, and stop() leaves nothing listening', async (t) => {
  const w = await world(t);
  w.children.at(-1)!.kill('SIGKILL');
  await until(() => w.relay.status().state === 'retrying', 3000);
  await until(() => w.relay.status().state === 'up', 8000);
  const socket = await phone(w.port, 'relay.example.test');
  const echoed = nextData(socket);
  socket.write('after the drop');
  assert.equal(await echoed, 'after the drop');
  socket.destroy();

  await w.relay.stop();
  assert.equal(w.relay.status().state, 'stopped');
  assert.ok(w.children.every((c) => c.exitCode !== null || c.signalCode !== null), 'every session process has ended');
  await until(async () => {
    const probe = netConnect(w.port, '127.0.0.1');
    return new Promise<boolean>((resolve) => {
      probe.once('connect', () => (probe.destroy(), resolve(false)));
      probe.once('error', () => resolve(true));
    });
  }, 3000);
});

test('the forwarder exits on its own when the session’s input ends (the ssh connection is gone)', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mg-relay-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const child = runForwarder(await installForwarder(dir), await freePort(), '-');
  await new Promise((resolve) => child.stdout!.once('data', resolve));
  const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
  child.stdin!.end();
  assert.equal(await exited, 0);
});

test('a forwarder that is not the installed version is still used, with a warning on the settings page', async (t) => {
  const w = await world(t, 'relay.example.test', `${FORWARDER_PY}\n# changed on the server\n`);
  assert.match(w.relay.status().message ?? '', /版本不一样/);
  assert.equal(w.logs.find((l) => l.message === 'mobile gateway: relay up')?.fields?.sameProgram, false);
});

test('a key line added without its command= pin is named as such, not shown as a bare ssh error', async (t) => {
  const relay = new SshRelay({
    config: { address: { host: '203.0.113.10', port: 9443 }, ssh: 'relay@example.invalid' },
    gatewayPort: 1,
    keyPath: '/nonexistent',
    log: () => {},
    // What the server's shell says when the key may run anything and ssh asks for the sentinel command.
    spawn: () => spawn('/bin/sh', ['-c', `echo "sh: 1: ${UNPINNED_SENTINEL}: not found" >&2; exit 127`], { stdio: ['pipe', 'pipe', 'pipe'] }),
    backoffMs: [60_000],
  });
  relay.start();
  t.after(() => relay.stop());
  await until(() => relay.status().state === 'retrying', 3000);
  assert.match(relay.status().message ?? '', /少了 command=/);
});
