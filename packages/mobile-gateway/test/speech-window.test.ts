import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_WINDOW_BYTES, SpeechWindows, WINDOW_IDLE_MS, wav } from '../src/http/speech-window.ts';
import { DeviceRegistry } from '../src/pairing/devices.ts';
import { call } from './https-client.ts';
import { boot, state } from './integration-world.ts';

const pcm = (samples: number[]) => Buffer.from(Int16Array.from(samples).buffer);
const samplesOf = (wavFile: Buffer) => Array.from(new Int16Array(wavFile.buffer.slice(wavFile.byteOffset + 44, wavFile.byteOffset + wavFile.length)));
const codeOf = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
};

test('a dictation window is assembled from parts, each sample uploaded once', () => {
  const windows = new SpeechWindows(() => 0);
  const first = windows.accept('dev_a', 'w1', 1, 0, pcm([1, 2, 3]));
  assert.deepEqual(samplesOf(first), [1, 2, 3]);
  const second = windows.accept('dev_a', 'w1', 2, 3, pcm([4, 5]));
  assert.deepEqual(samplesOf(second), [1, 2, 3, 4, 5]);
  assert.equal(second.readUInt32LE(24), 16_000, 'a 16 kHz WAV');
  assert.equal(second.readUInt32LE(40), 10, 'the data size is the samples so far');
  assert.deepEqual(samplesOf(first), [1, 2, 3], 'an earlier answer is a copy, not the live buffer');
});

test('a part the phone gave up on never leaves stray audio: the next part starts where the phone knows the Mac is', () => {
  const windows = new SpeechWindows(() => 0);
  windows.accept('dev_a', 'w1', 1, 0, pcm([1, 2]));
  // Arrived although the phone cancelled it (dictation stopped mid-request).
  windows.accept('dev_a', 'w1', 2, 2, pcm([3, 4]));
  // The phone only knows samples 0..<2 arrived, so its last part starts at 2 and replaces what followed.
  assert.deepEqual(samplesOf(windows.accept('dev_a', 'w1', 3, 2, pcm([3, 4, 5]))), [1, 2, 3, 4, 5]);
  // The cancelled copy reaching here late is refused instead of being applied twice.
  assert.equal(codeOf(() => windows.accept('dev_a', 'w1', 2, 2, pcm([3, 4]))), 'window_stale');
  assert.deepEqual(samplesOf(windows.accept('dev_a', 'w1', 4, 5, pcm([]))), [1, 2, 3, 4, 5]);
});

test('missing samples ask the phone to send the window from its start', () => {
  let now = 0;
  const windows = new SpeechWindows(() => now);
  assert.equal(codeOf(() => windows.accept('dev_a', 'w1', 1, 4, pcm([5]))), 'window_restart', 'unknown window');
  windows.accept('dev_a', 'w1', 1, 0, pcm([1, 2]));
  assert.equal(codeOf(() => windows.accept('dev_a', 'w1', 2, 3, pcm([4]))), 'window_restart', 'a gap');
  assert.deepEqual(samplesOf(windows.accept('dev_a', 'w1', 3, 0, pcm([1, 2, 3, 4]))), [1, 2, 3, 4], 'resent from the start');
  // The next window replaces the previous one; an old window is not kept around.
  windows.accept('dev_a', 'w2', 4, 0, pcm([9]));
  assert.equal(codeOf(() => windows.accept('dev_a', 'w1', 5, 4, pcm([5]))), 'window_restart');
  // Each phone has its own window.
  assert.deepEqual(samplesOf(windows.accept('dev_b', 'w1', 1, 0, pcm([7]))), [7]);
  assert.equal(windows.size, 2);
  // Idle windows are dropped.
  now = WINDOW_IDLE_MS + 1;
  assert.equal(codeOf(() => windows.accept('dev_a', 'w2', 6, 1, pcm([8]))), 'window_restart');
  assert.equal(windows.size, 0);
});

test('a window part must be whole samples and the window at most 6.5 s', () => {
  const windows = new SpeechWindows(() => 0);
  assert.equal(codeOf(() => windows.accept('dev_a', 'w1', 1, 0, Buffer.from([1, 2, 3]))), 'bad_request');
  assert.equal(codeOf(() => windows.accept('dev_a', 'w1', 1, 0, Buffer.alloc(MAX_WINDOW_BYTES + 2))), 'body_too_large');
  windows.accept('dev_a', 'w1', 1, 0, Buffer.alloc(MAX_WINDOW_BYTES - 2));
  assert.equal(codeOf(() => windows.accept('dev_a', 'w1', 2, MAX_WINDOW_BYTES / 2 - 1, Buffer.alloc(4))), 'body_too_large');
  assert.equal(wav(Buffer.alloc(0)).length, 44);
});

test('phone dictation: windows sent in parts reach the Mac whole, and each window is logged without audio, text or key', async () => {
  const fake = state();
  const seen: number[][] = [];
  fake.todoRoute = ({ path, body }) => {
    if (path !== '/api/voice-input/transcribe') return undefined;
    seen.push(samplesOf(Buffer.from(body.audio as string, 'base64')));
    return { status: 200, body: { text: `heard ${seen.length}` } };
  };
  const lines: Array<{ message: string; fields?: Record<string, unknown> }> = [];
  const g = await boot(fake, { log: (_level, message, fields) => lines.push({ message, fields }) });
  try {
    const { code } = await new DeviceRegistry(g.storage).createPairCode();
    const paired = await call(g.port, 'POST', '/v1/pair', { body: { code, deviceName: 'Sample', platform: 'ios' } });
    const key = paired.body.deviceKey as string;
    const part = (query: string, samples: number[], headers: Record<string, string> = {}) =>
      call(g.port, 'POST', '/v1/speech/input/transcribe?' + query, { key, raw: pcm(samples), headers });

    const one = await part('window=abc-1&seq=1&from=0', [1, 2, 3], { 'cf-ray': '8f00aa11bb22cc33-LAX' });
    assert.deepEqual(one.body, { text: 'heard 1' });
    assert.deepEqual((await part('window=abc-1&seq=2&from=3', [4, 5])).body, { text: 'heard 2' });
    assert.deepEqual(seen, [[1, 2, 3], [1, 2, 3, 4, 5]]);

    const restart = await part('window=abc-2&seq=3&from=5', [6]);
    assert.equal(restart.status, 409);
    assert.equal(restart.body.code, 'window_restart');
    assert.equal((await part('window=abc-1&seq=1&from=3', [4])).body.code, 'window_stale');
    assert.equal((await part('window=bad/id&seq=4&from=0', [1])).status, 400);
    assert.equal((await part('window=abc-3&seq=0&from=0', [1])).status, 400);
    assert.equal(seen.length, 2, 'refused parts never reach the Mac');

    // The original whole-window JSON request still works for a phone that has not been updated.
    assert.deepEqual((await call(g.port, 'POST', '/v1/speech/input/transcribe', { key, body: { audio: wav(pcm([8])).toString('base64') } })).body,
      { text: 'heard 3' });

    const logged = lines.filter((line) => line.message === 'mobile gateway: dictation window');
    assert.equal(logged.length, 3, 'one line per window sent to the Mac');
    assert.deepEqual(
      logged.map(({ fields }) => [fields?.deviceId, fields?.from, fields?.bytes, fields?.incremental, fields?.outcome, fields?.edge]),
      [
        [paired.body.deviceId, 0, 6, true, 'ok', 'LAX'],
        [paired.body.deviceId, 3, 4, true, 'ok', undefined],
        [paired.body.deviceId, undefined, wav(pcm([8])).toString('base64').length, false, 'ok', undefined],
      ],
    );
    assert.ok(logged.every(({ fields }) => typeof fields?.receiveMs === 'number' && typeof fields?.recognizerMs === 'number'));
    const text = JSON.stringify(lines);
    assert.ok(!text.includes(key) && !text.includes('heard') && !text.includes('8f00aa11bb22cc33'), 'no key, transcript or ray id');
  } finally {
    await g.close();
  }
});
