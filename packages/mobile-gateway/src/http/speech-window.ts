import { HttpError } from './io.js';

/**
 * The dictation window a phone is speaking into, assembled on the Mac.
 *
 * The recognizer needs the whole window every time it is asked, but the phone's link to the Mac can be
 * slow (a tunnel across the internet). So the phone uploads each sample once: it sends only what the
 * gateway does not have yet, `from` the first new sample, and the window is rebuilt here, next to the
 * recognizer. PCM is 16-bit little-endian, mono, 16 kHz, as the phone records it.
 *
 * Each request starts at a sample the gateway already holds and replaces whatever followed it, so a
 * request the phone gave up on (it may or may not have arrived) never leaves stray audio behind. A
 * request older than one already taken for the window (`seq`) is refused: it can only be a late copy.
 * When the gateway is missing samples (restarted, idle too long, another window), it answers
 * `window_restart` and the phone sends the window again from its start.
 */
export const SAMPLE_RATE = 16_000;
/** 6.5 s, the longest window the Mac accepts. */
export const MAX_WINDOW_BYTES = 6.5 * SAMPLE_RATE * 2;
/** A window nobody added to for this long is dropped. */
export const WINDOW_IDLE_MS = 60_000;

interface Window {
  id: string;
  seq: number;
  pcm: Buffer;
  length: number;
  touched: number;
}

export class SpeechWindows {
  private readonly byDevice = new Map<string, Window>();

  constructor(private readonly now: () => number) {}

  /** Adds one part of a window and returns a WAV of the whole window so far (a copy). */
  accept(deviceId: string, id: string, seq: number, from: number, delta: Buffer): Buffer {
    const now = this.now();
    for (const [device, window] of this.byDevice) {
      if (now - window.touched > WINDOW_IDLE_MS) this.byDevice.delete(device);
    }
    if (delta.length % 2 !== 0) throw new HttpError(400, 'bad_request', 'Audio must be whole 16-bit samples');
    const start = from * 2;
    if (start + delta.length > MAX_WINDOW_BYTES) throw new HttpError(413, 'body_too_large', 'This recording window is too long');
    let window = this.byDevice.get(deviceId);
    if (!window || window.id !== id) {
      if (from !== 0) throw restart();
      window = { id, seq: 0, pcm: Buffer.alloc(MAX_WINDOW_BYTES), length: 0, touched: now };
      this.byDevice.set(deviceId, window);
    }
    if (seq <= window.seq) throw new HttpError(409, 'window_stale', 'A later part of this window already arrived');
    if (start > window.length) throw restart();
    delta.copy(window.pcm, start);
    window.length = start + delta.length;
    window.seq = seq;
    window.touched = now;
    return wav(window.pcm.subarray(0, window.length));
  }

  /** How many windows are held (tests). */
  get size(): number {
    return this.byDevice.size;
  }
}

function restart(): HttpError {
  return new HttpError(409, 'window_restart', 'Send this recording window again from its start');
}

/** A 16 kHz mono 16-bit WAV around `pcm`, copied. */
export function wav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
