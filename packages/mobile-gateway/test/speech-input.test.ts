import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { request } from 'node:https';
import { Readable } from 'node:stream';
import test from 'node:test';
import type { RouteServices } from '../src/http/routes.ts';
import { serveSpeechInput } from '../src/http/speech-input.ts';
import { DeviceRegistry, type DeviceRecord } from '../src/pairing/devices.ts';
import { boot, state } from './integration-world.ts';
import { call } from './https-client.ts';

test('phone dictation: reads and starts only the Mac recognizer, and a transcript only returns to the phone', async () => {
  const fake = state();
  let status = 'not_configured';
  let recognizerDown = false;
  fake.todoRoute = ({ path, body }) => {
    if (path === '/api/services') {
      return {
        status: 200,
        body: {
          services: [
            { id: 'whisper-stt', enabled: status !== 'not_configured', status, installed: true, endpoint: 'private' },
            { id: 'other', status: 'healthy', installed: true },
          ],
        },
      };
    }
    if (path === '/api/services/whisper-stt/start') {
      assert.deepEqual(body, {});
      status = 'healthy';
      return { status: 200, body: { ok: true, output: 'private log line' } };
    }
    if (path === '/api/voice-input/transcribe') {
      if (recognizerDown) return { status: 503, body: { error: 'Speech recognition unavailable' } };
      assert.equal(body.audio, 'UklGRg==');
      return { status: 200, body: { text: 'A draft', extra: 'private' } };
    }
    return undefined;
  };
  const g = await boot(fake);
  try {
    const { code } = await new DeviceRegistry(g.storage).createPairCode();
    const paired = await call(g.port, 'POST', '/v1/pair', { body: { code, deviceName: 'Sample', platform: 'ios' } });
    const key = paired.body.deviceKey as string;
    const input = (path = '', method = 'GET', body?: unknown) =>
      call(g.port, method, '/v1/speech/input' + path, { key, ...(body === undefined ? {} : { body }) });

    assert.equal((await call(g.port, 'GET', '/v1/speech/input')).status, 401);
    assert.deepEqual((await input()).body, { installed: true, ready: false, starting: false });

    status = 'starting';
    assert.deepEqual((await input()).body, { installed: true, ready: false, starting: true });
    status = 'not_configured';

    assert.equal((await input('/stop', 'POST', {})).status, 404);
    assert.equal((await input('/start', 'GET')).status, 405);
    assert.deepEqual((await input('/start', 'POST', {})).body, { ok: true });
    assert.deepEqual((await input()).body, { installed: true, ready: true, starting: false });

    assert.equal((await input('/transcribe', 'POST', {})).status, 400);
    assert.deepEqual((await input('/transcribe', 'POST', { audio: 'UklGRg==' })).body, { text: 'A draft' });

    recognizerDown = true;
    const down = await input('/transcribe', 'POST', { audio: 'UklGRg==' });
    assert.equal(down.status, 503);
    assert.equal(down.body.code, 'speech_unavailable');

    // Dictation writes only to the recognizer switch and the transcription route, as the owner session.
    const writes = g.upstream.todoCalls.filter((entry) => entry.method !== 'GET');
    assert.deepEqual([...new Set(writes.map((entry) => entry.path))].sort(), [
      '/api/services/whisper-stt/start',
      '/api/voice-input/transcribe',
    ]);
    assert.ok(writes.every((entry) => entry.csrf && entry.origin));
  } finally {
    await g.close();
  }
});

const within = <T>(promise: Promise<T>, ms: number, what: string) =>
  Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what} within ${ms} ms`)), ms))]);

test('phone dictation: when the phone hangs up mid-transcription, the request to the Mac is cancelled too', async () => {
  const fake = state();
  let arrived!: () => void;
  const reachedMac = new Promise<void>((resolve) => (arrived = resolve));
  let dropped!: () => void;
  const macRequestClosed = new Promise<void>((resolve) => (dropped = resolve));
  fake.heldRoute = ({ path, res }) => {
    if (path !== '/api/voice-input/transcribe') return false;
    // The recognizer is still working on this window: no answer until the gateway gives up on it.
    res.on('close', () => dropped());
    arrived();
    return true;
  };
  const g = await boot(fake);
  try {
    const { code } = await new DeviceRegistry(g.storage).createPairCode();
    const paired = await call(g.port, 'POST', '/v1/pair', { body: { code, deviceName: 'Sample', platform: 'ios' } });
    const payload = Buffer.from(JSON.stringify({ audio: 'UklGRg==' }));
    const phone = request({
      host: '127.0.0.1',
      port: g.port,
      method: 'POST',
      path: '/v1/speech/input/transcribe',
      rejectUnauthorized: false,
      agent: false,
      headers: { authorization: `Bearer ${paired.body.deviceKey}`, 'content-type': 'application/json', 'content-length': payload.length },
    });
    let answered = false;
    phone.on('response', () => (answered = true));
    phone.on('error', () => {});
    phone.end(payload);

    await within(reachedMac, 5_000, 'the window reaches the Mac');
    phone.destroy();
    // Well before the gateway's own 30 s upstream timeout.
    await within(macRequestClosed, 3_000, 'the Mac request is cancelled after the phone hangs up');
    assert.equal(answered, false);
  } finally {
    await g.close();
  }
});

test('phone dictation: a window the phone gave up on is never answered, and the hang-up listener is removed', async () => {
  const device = { platform: 'ios' } as DeviceRecord;
  const phoneRequest = () =>
    Object.assign(Readable.from([Buffer.from(JSON.stringify({ audio: 'UklGRg==' }))]), { method: 'POST', headers: { 'content-type': 'application/json' } });
  const phoneResponse = () => {
    const res = Object.assign(new EventEmitter(), { writableEnded: false, headersSent: false, writes: 0 });
    const write = () => {
      res.writes += 1;
      return res;
    };
    return Object.assign(res, { writeHead: write, end: () => write().emit('finish') }) as unknown as typeof res & ServerResponse;
  };
  const run = (upstreamJson: (signal: AbortSignal | undefined) => Promise<unknown>) => {
    let seen: AbortSignal | undefined;
    const s = {
      webBase: 'https://127.0.0.1:3003',
      log: () => {},
      upstream: {
        json: (_method: string, _path: string, _body: unknown, _headers: unknown, signal?: AbortSignal) => {
          seen = signal;
          return upstreamJson(signal);
        },
      },
    } as unknown as RouteServices;
    const res = phoneResponse();
    const handled = serveSpeechInput(s, phoneRequest() as never, res, '/v1/speech/input/transcribe', device, () => {});
    return { res, handled, signal: () => seen };
  };
  const waitForUpstream = async (signal: () => AbortSignal | undefined) => {
    for (let i = 0; i < 50 && !signal(); i += 1) await new Promise((resolve) => setImmediate(resolve));
    assert.ok(signal(), 'the transcription request carries a cancellation signal');
  };

  // The Mac answers late anyway: nothing goes back on the closed connection.
  let late!: (value: unknown) => void;
  const ignoresCancel = run(() => new Promise((resolve) => (late = resolve)));
  await waitForUpstream(ignoresCancel.signal);
  ignoresCancel.res.emit('close');
  assert.equal(ignoresCancel.signal()?.aborted, true);
  late({ text: 'too late' });
  await ignoresCancel.handled;
  assert.equal(ignoresCancel.res.writes, 0);
  assert.equal(ignoresCancel.res.listenerCount('close'), 0);

  // The request to the Mac fails because it was cancelled: no error answer either.
  const cancelled = run(
    (signal) => new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('upstream request aborted')), { once: true })),
  );
  await waitForUpstream(cancelled.signal);
  cancelled.res.emit('close');
  await cancelled.handled;
  assert.equal(cancelled.res.writes, 0);
  assert.equal(cancelled.res.listenerCount('close'), 0);

  // A window that finishes normally is answered once and leaves no listener behind.
  const normal = run(async () => ({ text: 'A draft' }));
  await normal.handled;
  assert.ok(normal.res.writes > 0);
  assert.equal(normal.signal()?.aborted, false);
  assert.equal(normal.res.listenerCount('close'), 0);
});
