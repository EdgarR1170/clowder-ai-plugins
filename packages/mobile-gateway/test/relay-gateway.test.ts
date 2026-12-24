// The relay line through the whole gateway plugin (F124 709): the settings switch it on, a paired phone reads where
// it is over the LAN line, reaches the same gateway through the real forwarder behind the relay certificate, and
// the switch (or stopping the plugin) ends the ssh session. ssh is replaced by the forwarder itself; all data is
// made up and everything listens on loopback.
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { connect as netConnect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createMobileGatewayPlugin } from '../src/index.ts';
import { DeviceRegistry } from '../src/pairing/devices.ts';
import { FORWARDER_SHA256 } from '../src/relay/forwarder.ts';
import { startFakeUpstream } from './fake-upstream.ts';
import { memoryStorage } from './helpers.ts';
import { call, until } from './https-client.ts';
import { state } from './integration-world.ts';
import { freePort, installForwarder, sshStandIn } from './relay-world.ts';

const ended = (c: ChildProcess) => c.exitCode !== null || c.signalCode !== null;

function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = netConnect(port, '127.0.0.1');
    probe.once('connect', () => (probe.destroy(), resolve(true)));
    probe.once('error', () => resolve(false));
  });
}

test('the gateway keeps the relay line its settings ask for; phones learn it over a trusted line; the switch ends it', async (t) => {
  const upstream = await startFakeUpstream(state());
  const dataPath = await mkdtemp(join(tmpdir(), 'mg-relay-gw-'));
  const server = await mkdtemp(join(tmpdir(), 'mg-relay-server-'));
  const port = await freePort();
  const relayPort = await freePort();
  const values: Record<string, unknown> = {
    port,
    relayEnabled: true,
    relayAddress: `127.0.0.1:${relayPort}`,
    relayLogin: 'relay@example.invalid',
    relayLabel: '示例云',
  };
  const children: ChildProcess[] = [];
  const logs: string[] = [];
  const storage = memoryStorage();
  const host = {
    dataPath,
    storage,
    config: { get: async (key: string) => values[key] },
    log: (_level: string, message: string, fields?: Record<string, unknown>) => void logs.push(JSON.stringify({ message, fields })),
  };
  const definition = createMobileGatewayPlugin({
    upstreamBase: upstream.url,
    webBase: upstream.url,
    bindHost: '127.0.0.1',
    resizeAvatar: async (image) => image,
    relay: { spawn: sshStandIn(await installForwarder(server), relayPort, '-', children), backoffMs: [50] },
  }).create();
  const settings = definition.settings(host);
  const activation = await definition.start(host);
  t.after(async () => {
    await activation.stop();
    await upstream.close();
    await rm(dataPath, { recursive: true, force: true });
    await rm(server, { recursive: true, force: true });
  });
  const relayRow = async () => ((await settings.actions['mobile.devices']!({})) as any).data.rows.find((r: any) => r.key === 'relay');
  await until(async () => (await relayRow())?.label === '中转已连上', 10_000);

  const { code } = await new DeviceRegistry(storage).createPairCode();
  const key = (await call(port, 'POST', '/v1/pair', { body: { code, deviceName: '示例 iPhone', platform: 'ios' } })).body.deviceKey as string;
  const lan = await call(port, 'GET', '/v1/routes', { key });
  assert.equal(lan.status, 200);
  const relay = lan.body.relay;
  assert.deepEqual([relay.host, relay.port, relay.label], ['127.0.0.1', relayPort, '示例云']);
  assert.match(relay.fingerprint, /^[0-9a-f]{64}$/);
  assert.notEqual(relay.fingerprint, lan.fingerprint, 'the relay line has a certificate of its own, not the one naming this Mac');
  assert.equal((await call(port, 'GET', '/v1/routes')).status, 401, 'only paired devices are told');

  const via = await call(relayPort, 'GET', '/v1/routes', { key });
  assert.equal(via.status, 200, 'the same gateway answers through the relay');
  assert.equal(via.fingerprint, relay.fingerprint, 'behind exactly the certificate the phone was told to pin');
  assert.deepEqual(via.body, lan.body);
  assert.equal((await call(relayPort, 'GET', '/v1/home')).status, 401, 'and asks for a device key like every other way in');

  const steps = (await settings.actions['mobile.relayKey']!({})) as { render: string; data: string };
  assert.equal(steps.render, 'text');
  assert.match(steps.data, /^restrict,command="[^"]+" ssh-ed25519 \S+ cat-cafe phone relay$/m, 'the one key line, ready to paste');
  assert.ok(steps.data.includes(FORWARDER_SHA256), 'with the hash the installed file must have');
  assert.ok(!steps.data.includes('PRIVATE KEY'));
  assert.equal((await stat(join(dataPath, 'relay', 'forwarder.py'))).mode & 0o777, 0o644);
  assert.ok(!logs.join('\n').includes('PRIVATE KEY'));

  const sessions = children.length;
  values.relayLabel = '';
  await activation.configRefresh();
  assert.equal((await call(port, 'GET', '/v1/routes', { key })).body.relay.label, undefined, 'renamed (to the phone’s default)');
  assert.equal(children.length, sessions, 'without a new ssh session');

  values.relayEnabled = false;
  await activation.configRefresh();
  assert.ok(children.length >= 1 && children.every(ended), 'switching it off ends the ssh session');
  assert.equal((await relayRow()) ?? null, null);
  assert.equal((await call(port, 'GET', '/v1/routes', { key })).body.relay, null);
  await until(async () => !(await listening(relayPort)), 3000);
  assert.equal(((await call(port, 'GET', '/v1/routes', { key })).status), 200, 'the gateway itself kept running');

  values.relayEnabled = true;
  await activation.configRefresh();
  await until(async () => (await relayRow())?.label === '中转已连上', 10_000);
  assert.equal((await call(port, 'GET', '/v1/routes', { key })).body.relay.fingerprint, relay.fingerprint, 'the same certificate after a restart');
  await activation.stop();
  assert.ok(children.every(ended), 'stopping the plugin ends the session too');
});
