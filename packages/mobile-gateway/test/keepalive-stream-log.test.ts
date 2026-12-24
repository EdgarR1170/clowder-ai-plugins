import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DeviceRegistry } from '../src/pairing/devices.ts';
import { createMobileGatewayPlugin } from '../src/index.ts';
import type { SettingsRow } from '../src/settings.ts';
import { SseHub } from '../src/sse/hub.ts';
import { memoryStorage } from './helpers.ts';
import { call, events } from './https-client.ts';

class FakeResponse extends EventEmitter {
  text = '';
  destroyed = false;
  writeHead() {
    return this;
  }
  write(chunk: string) {
    this.text += chunk;
    return true;
  }
  end() {
    this.emit('close');
  }
  get writableLength() {
    return Buffer.byteLength(this.text);
  }
  destroy() {
    this.destroyed = true;
    this.emit('close');
  }
}

test('the hub reports each device stream opening and closing once, whatever closed it', () => {
  const seen: string[] = [];
  const h = new SseHub({
    startId: 100,
    pingMs: 60_000,
    maxPendingBytes: 200,
    focusOf: () => null,
    onStream: ({ deviceId, change, open }) => seen.push(`${deviceId} ${change} ${open}`),
  });
  const a = new FakeResponse();
  const b = new FakeResponse();
  h.attach(a as never, 'phone', undefined);
  h.attach(b as never, 'phone', undefined);
  a.emit('close');
  a.emit('error');
  assert.deepEqual(seen, ['phone opened 1', 'phone opened 2', 'phone closed 1'], 'a second close of the same stream is not reported');

  for (let n = 0; n < 6; n += 1) h.publish('status', { n, pad: 'x'.repeat(40) });
  assert.equal(b.destroyed, true);
  assert.deepEqual(seen.at(-1), 'phone closed 0', 'a stalled drop is reported');

  const revoked = new FakeResponse();
  h.attach(revoked as never, 'watch', undefined);
  h.closeDevice('watch');
  assert.deepEqual(seen.slice(-2), ['watch opened 1', 'watch closed 0'], 'a revoke is reported too');

  const last = new FakeResponse();
  h.attach(last as never, 'phone', undefined);
  h.close();
  assert.deepEqual(seen.slice(-2), ['phone opened 1', 'phone closed 0'], 'stopping the gateway reports what it closed');
});

async function start() {
  const dataPath = await mkdtemp(join(tmpdir(), 'mg-keepalive-'));
  const lines: Array<{ level: string; message: string; fields?: Record<string, unknown> }> = [];
  const storage = memoryStorage();
  const host = {
    dataPath,
    storage,
    config: { get: async () => undefined },
    log: (level: string, message: string, fields?: Record<string, unknown>) => lines.push({ level, message, fields }),
  };
  const definition = createMobileGatewayPlugin({ upstreamBase: 'http://127.0.0.1:9', bindHost: '127.0.0.1', listenPort: 0 }).create();
  const activation = await definition.start(host);
  const rows = (await definition.settings(host).actions['mobile.devices']!({})) as { data: { rows: readonly Pick<SettingsRow, 'detail'>[] } };
  const port = Number(/:(\d+)$|端口 (\d+)/.exec(rows.data.rows[0]!.detail)!.slice(1).find(Boolean));
  return {
    port,
    storage,
    lines,
    async close() {
      await activation.stop();
      await rm(dataPath, { recursive: true, force: true });
    },
  };
}

test('the gateway announces a 120 s idle keep-alive timeout', async () => {
  const g = await start();
  try {
    // cloudflared may reuse an idle origin connection for up to 90 s; Node's default idle timeout is 5 s.
    // A timeout longer than the tunnel's reuse window lowers the chance of reusing a connection closed here.
    const reply = await call(g.port, 'GET', '/v1/home', { headers: { connection: 'keep-alive' } });
    assert.equal(reply.status, 401);
    assert.equal(reply.headers['keep-alive'], 'timeout=120');
  } finally {
    await g.close();
  }
});

test('the gateway logs which device opened and closed its event stream', async () => {
  const g = await start();
  try {
    const { code } = await new DeviceRegistry(g.storage).createPairCode();
    const paired = await call(g.port, 'POST', '/v1/pair', { body: { code, deviceName: '示例 iPhone', platform: 'ios' } });
    assert.equal(paired.status, 200);
    const deviceId: unknown = paired.body.deviceId;
    assert.match(String(deviceId), /^dev_/);
    const stream = events(g.port, paired.body.deviceKey);
    const streamLines = () => g.lines.filter((l) => l.message.startsWith('mobile gateway: event stream'));
    const until = async (pred: () => boolean) => {
      for (let i = 0; i < 100 && !pred(); i += 1) await new Promise((r) => setTimeout(r, 20));
    };
    await until(() => streamLines().length >= 1);
    stream.close();
    await until(() => streamLines().length >= 2);
    const [opened, closed] = streamLines();
    assert.equal(opened?.message, 'mobile gateway: event stream opened');
    assert.deepEqual(opened?.fields, { deviceId, platform: 'ios', open: 1 });
    assert.equal(closed?.message, 'mobile gateway: event stream closed');
    assert.equal(closed?.fields?.deviceId, deviceId);
    assert.equal(closed?.fields?.open, 0);
    assert.equal(typeof closed?.fields?.openMs, 'number');
    assert.ok(!JSON.stringify(g.lines).includes(paired.body.deviceKey), 'the device key never reaches the log');
  } finally {
    await g.close();
  }
});
