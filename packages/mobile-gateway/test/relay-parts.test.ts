// The relay line's parts on their own (F124 709): the frames on the ssh session, the Mac's end of it, what ssh is
// asked to do, the server's key line, the settings and the key. All data is made up.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { configuredRelay } from '../src/relay/config.ts';
import { authorizedKeysLine, FORWARDER_SERVER_PATH, sniFor } from '../src/relay/forwarder.ts';
import { ensureRelayKey } from '../src/relay/key.ts';
import { CHUNK, CLOSE, CREDIT, DATA, FrameReader, MAX_STREAMS, MuxBridge, OPEN, WINDOW, frame } from '../src/relay/mux.ts';
import { SshRelay } from '../src/relay/ssh-relay.ts';

/** A gateway connection that takes writes but never finishes writing them (its reader is stuck). */
function stuckSocket() {
  const socket = Object.assign(new EventEmitter(), {
    written: 0,
    destroyed: false,
    setNoDelay() {},
    pause() {},
    resume() {},
    end() {},
    write(data: Buffer) {
      socket.written += data.length;
      return false;
    },
    destroy() {
      socket.destroyed = true;
    },
  });
  return socket;
}

function bridge() {
  const sent: Array<{ kind: number; id: number; size: number }> = [];
  const sockets: Array<ReturnType<typeof stuckSocket>> = [];
  const reader = new FrameReader();
  const b = new MuxBridge({
    gatewayPort: 1,
    connectGateway: () => {
      const s = stuckSocket();
      sockets.push(s);
      return s as unknown as Socket;
    },
    write: (bytes) => {
      for (const f of reader.push(bytes)) sent.push({ kind: f.kind, id: f.id, size: f.payload.length });
      return true;
    },
    onNote: () => {},
  });
  return { b, sent, sockets };
}

test('frames: a payload over 64 KB or an unknown kind means the stream is not from our forwarder', () => {
  assert.throws(() => new FrameReader().push(frame(DATA, 1, Buffer.alloc(CHUNK + 1))), /unexpected frame/);
  assert.throws(() => new FrameReader().push(Buffer.from([9, 0, 0, 0, 1, 0, 0, 0, 0])), /unexpected frame/);
  const halves = frame(DATA, 7, Buffer.from('split'));
  const reader = new FrameReader();
  assert.deepEqual(reader.push(halves.subarray(0, 6)), []);
  const [whole] = reader.push(halves.subarray(6));
  assert.deepEqual([whole!.kind, whole!.id, whole!.payload.toString()], [DATA, 7, 'split']);
});

test('the Mac’s end drops frames for connections it does not have', () => {
  const { b, sent, sockets } = bridge();
  b.receive(Buffer.concat([frame(DATA, 99, Buffer.from('stray')), frame(CREDIT, 99, Buffer.alloc(4)), frame(CLOSE, 99)]));
  assert.equal(sockets.length, 0, 'no gateway connection opened for them');
  assert.deepEqual(sent, [], 'and nothing sent back');
  assert.equal(b.open, 0);
});

test('a server that sends past one connection’s window loses that connection, not the session', () => {
  const { b, sent, sockets } = bridge();
  b.receive(Buffer.concat([frame(OPEN, 1), frame(OPEN, 2)]));
  for (let i = 0; i < WINDOW / CHUNK; i += 1) b.receive(frame(DATA, 1, Buffer.alloc(CHUNK)));
  assert.equal(sockets[0]!.written, WINDOW, 'the whole window was taken');
  assert.equal(sockets[0]!.destroyed, false);
  b.receive(frame(DATA, 1, Buffer.alloc(1)));
  assert.equal(sockets[0]!.destroyed, true, 'one byte more ends it');
  assert.deepEqual(sent.at(-1), { kind: CLOSE, id: 1, size: 0 }, 'and the server is told');
  assert.equal(b.open, 1, 'the other connection is still there');
  b.receive(frame(DATA, 2, Buffer.from('fine')));
  assert.equal(sockets[1]!.written, 4);
});

test('ssh is asked for no forwarding at all, with the relay’s own key only', () => {
  const relay = new SshRelay({
    config: { address: { host: '203.0.113.10', port: 9443 }, ssh: 'root@203.0.113.10' },
    gatewayPort: 48124,
    keyPath: '/data/relay/id_ed25519',
    log: () => {},
  });
  const args = relay.args();
  for (const flag of ['-R', '-L', '-D', '-A', '-X', '-W']) assert.ok(!args.includes(flag), `no ${flag}`);
  assert.deepEqual(args.slice(args.indexOf('-i'), args.indexOf('-i') + 2), ['-i', '/data/relay/id_ed25519']);
  for (const option of ['IdentitiesOnly=yes', 'BatchMode=yes', 'ClearAllForwardings=yes', 'ServerAliveInterval=15', 'ControlMaster=no']) {
    assert.ok(args.includes(option), option);
  }
  assert.equal(args[args.indexOf('--') + 1], 'root@203.0.113.10', 'the login follows `--`, so it can never be read as an option');
});

test('the server line lets the key start the installed forwarder as nobody, and nothing else', () => {
  const line = authorizedKeysLine('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample cat-cafe phone relay', 9443, sniFor('relay.example.test'));
  const options = line.slice(0, line.indexOf('" ssh-ed25519') + 1);
  assert.ok(options.startsWith('restrict,command="'), options.slice(0, 40));
  for (const opened of ['port-forwarding', 'permitlisten', 'permitopen', 'agent-forwarding', 'pty', 'X11', 'user-rc']) {
    assert.ok(!options.includes(opened), `nothing re-opened: ${opened}`);
  }
  const command = options.slice('restrict,command="'.length, -1);
  assert.ok(!command.includes('"'), 'the command holds no double quote, so the line parses as written');
  const run = `/usr/bin/python3 -I -u ${FORWARDER_SERVER_PATH} 9443 relay.example.test`;
  assert.ok(command.includes(`exec setpriv --reuid=65534 --regid=65534 --clear-groups --no-new-privs ${run};`), command);
  assert.ok(!/\$SSH_ORIGINAL_COMMAND|\bsh -c\b|\beval\b/.test(command), 'nothing the client sends is run');
  assert.ok(line.endsWith(' ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample cat-cafe phone relay'));
  assert.equal(sniFor('203.0.113.10'), '-');
});

test('relay settings: off unless switched on; both fields, a usable port and a login that is not an option', async () => {
  const from = (values: Record<string, unknown>) => configuredRelay({ get: async (key) => values[key] });
  assert.deepEqual(await from({ relayAddress: '203.0.113.10:9443', relayLogin: 'root@203.0.113.10' }), { relay: null });
  assert.deepEqual(await from({ relayEnabled: 'false', relayAddress: '203.0.113.10:9443', relayLogin: 'root@203.0.113.10' }), { relay: null });
  assert.deepEqual(await from({ relayEnabled: 'true', relayAddress: '203.0.113.10:9443', relayLogin: 'root@203.0.113.10' }), {
    relay: { address: { host: '203.0.113.10', port: 9443 }, ssh: 'root@203.0.113.10', label: null },
  });
  assert.deepEqual(await from({ relayEnabled: true, relayAddress: 'Relay.Example.Test:9443', relayLogin: 'root@203.0.113.10' }), {
    relay: { address: { host: 'relay.example.test', port: 9443 }, ssh: 'root@203.0.113.10', label: null },
  });
  const named = (label: string) => from({ relayEnabled: true, relayAddress: '203.0.113.10:9443', relayLogin: 'root@203.0.113.10', relayLabel: label });
  assert.equal(((await named(' 示例云 ')) as any).relay.label, '示例云', 'the phone’s name for the line');
  assert.equal(((await named('一二三四五六七八九十一二三')) as any).relay.label, null, 'over 12 characters: the phone’s own name');
  assert.equal(((await named('a\nb')) as any).relay.label, null);
  for (const bad of [
    { relayEnabled: true, relayAddress: '', relayLogin: 'root@203.0.113.10' },
    { relayEnabled: true, relayAddress: '203.0.113.10:80', relayLogin: 'root@203.0.113.10' },
    { relayEnabled: true, relayAddress: '203.0.113.10', relayLogin: 'root@203.0.113.10' },
    { relayEnabled: true, relayAddress: '203.0.113.10:9443', relayLogin: '-oProxyCommand=touch' },
    { relayEnabled: true, relayAddress: '203.0.113.10:9443', relayLogin: 'root@host; rm' },
  ]) {
    assert.ok('error' in (await from(bad)), JSON.stringify(bad));
  }
  assert.ok('error' in (await configuredRelay({ get: async () => Promise.reject(new Error('gone')) })));
});

test('the relay key is made once in the plugin folder, readable only by this user', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mg-relay-key-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = await ensureRelayKey(dir);
  assert.match(first.publicKey, /^ssh-ed25519 \S+ cat-cafe phone relay$/);
  assert.equal((await stat(first.path)).mode & 0o777, 0o600);
  assert.equal((await stat(join(dir, 'relay'))).mode & 0o777, 0o700);
  const again = await ensureRelayKey(dir);
  assert.equal(again.publicKey, first.publicKey, 'the same key on every start');
  assert.ok((await readFile(first.path, 'utf8')).includes('PRIVATE KEY'));
});

test('the Mac’s end carries at most MAX_STREAMS connections: the rest are refused with CLOSE, and a freed place is reusable', () => {
  const { b, sent, sockets } = bridge();
  for (let id = 1; id <= MAX_STREAMS + 10; id++) b.receive(frame(OPEN, id));
  assert.equal(sockets.length, MAX_STREAMS, 'no gateway connection opened past the cap');
  assert.equal(b.open, MAX_STREAMS);
  assert.deepEqual(sent.filter((f) => f.kind === CLOSE).map((f) => f.id), Array.from({ length: 10 }, (_, i) => MAX_STREAMS + 1 + i));
  b.receive(frame(CLOSE, 1));
  b.receive(frame(OPEN, 1000));
  assert.equal(sockets.length, MAX_STREAMS + 1, 'a connection that ended gives its place to the next');
});
