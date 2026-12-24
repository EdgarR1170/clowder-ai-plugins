import { connect, type Socket } from 'node:net';

/**
 * Frames on the relay's ssh session (both directions): kind (1 byte), connection id (4), payload length (4), payload.
 * The server opens a connection (OPEN), both sides carry its bytes (DATA) and either side ends it (CLOSE). CREDIT
 * (a 4-byte count) gives the other side room to send that many more bytes on that connection. NOTE (id 0) is a
 * small JSON status line from the forwarder.
 */
export const OPEN = 1;
export const DATA = 2;
export const CLOSE = 3;
export const NOTE = 4;
export const CREDIT = 5;
const HEAD = 9;
/** Largest payload either side sends in one frame; a bigger one means the stream is not ours. */
export const CHUNK = 64 * 1024;
/** Bytes a side may have in flight on one connection before the other side has written them out. */
export const WINDOW = 256 * 1024;
/** Connections one session carries at once. The server limits each source address; this limits all of them together, since each one costs this process two file descriptors. */
export const MAX_STREAMS = 64;

export interface Frame {
  readonly kind: number;
  readonly id: number;
  readonly payload: Buffer;
}

export function frame(kind: number, id: number, payload: Buffer = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(HEAD);
  head.writeUInt8(kind, 0);
  head.writeUInt32BE(id, 1);
  head.writeUInt32BE(payload.length, 5);
  return Buffer.concat([head, payload]);
}

function credit(id: number, bytes: number): Buffer {
  const payload = Buffer.alloc(4);
  payload.writeUInt32BE(bytes, 0);
  return frame(CREDIT, id, payload);
}

/** Cuts a byte stream into frames; throws on a frame that cannot be one of ours. */
export class FrameReader {
  #buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): Frame[] {
    this.#buffer = this.#buffer.length ? Buffer.concat([this.#buffer, chunk]) : chunk;
    const out: Frame[] = [];
    while (this.#buffer.length >= HEAD) {
      const kind = this.#buffer.readUInt8(0);
      const size = this.#buffer.readUInt32BE(5);
      if (kind < OPEN || kind > CREDIT || size > CHUNK) throw new Error(`relay: unexpected frame (kind ${kind}, ${size} bytes)`);
      if (this.#buffer.length < HEAD + size) break;
      out.push({ kind, id: this.#buffer.readUInt32BE(1), payload: this.#buffer.subarray(HEAD, HEAD + size) });
      this.#buffer = this.#buffer.subarray(HEAD + size);
    }
    return out;
  }
}

export interface BridgeOptions {
  /** Sends bytes to the server; false means wait for `drained()` before sending more. */
  readonly write: (bytes: Buffer) => boolean;
  /** The gateway's relay listener on this Mac, as each relayed connection reaches it. */
  readonly connectGateway?: () => Socket;
  readonly gatewayPort: number;
  readonly onNote: (note: Record<string, unknown>) => void;
}

interface Stream {
  readonly socket: Socket;
  /** Bytes this side may still send to the server on this connection. */
  room: number;
  /** Bytes the server sent that are not written out to the gateway yet. */
  owed: number;
  /** Read from the gateway but not sent yet (no room); at most one read, since reading pauses meanwhile. */
  pending: Buffer[];
  /** The gateway closed it: CLOSE goes out once what is pending has been sent. */
  ended: boolean;
}

/**
 * The Mac's end of the session: each connection the server opens becomes a plain TCP connection to the gateway's
 * relay listener on this Mac, so the phone's TLS runs end to end with the gateway. Nothing here reads or changes
 * those bytes. Each connection keeps its own window both ways, so one that stops reading stalls only itself.
 */
export class MuxBridge {
  readonly #o: BridgeOptions;
  readonly #reader = new FrameReader();
  readonly #streams = new Map<number, Stream>();
  /** The ssh session's own pipe is full: nothing is read from any connection until it drains. */
  #blocked = false;

  constructor(options: BridgeOptions) {
    this.#o = options;
  }

  get open(): number {
    return this.#streams.size;
  }

  /** Bytes from the server. Throws when the stream is not frames from our forwarder. */
  receive(chunk: Buffer): void {
    for (const f of this.#reader.push(chunk)) {
      if (f.kind === NOTE) {
        try {
          this.#o.onNote(JSON.parse(f.payload.toString('utf8')) as Record<string, unknown>);
        } catch {
          // A note that is not JSON is dropped.
        }
        continue;
      }
      if (f.kind === OPEN) {
        if (!this.#streams.has(f.id)) {
          if (this.#streams.size >= MAX_STREAMS) this.#send(frame(CLOSE, f.id));
          else this.#open(f.id);
        }
        continue;
      }
      const stream = this.#streams.get(f.id);
      if (!stream) continue; // a connection this side no longer has (or never had): dropped
      if (f.kind === DATA) {
        if (stream.owed + f.payload.length > WINDOW) {
          // The server sent past this connection's window: end the connection, not the session.
          this.#end(f.id, stream, true);
          continue;
        }
        stream.owed += f.payload.length;
        const size = f.payload.length;
        stream.socket.write(f.payload, () => {
          if (this.#streams.get(f.id) !== stream) return;
          stream.owed -= size;
          this.#send(credit(f.id, size));
        });
      } else if (f.kind === CREDIT && f.payload.length === 4) {
        stream.room += f.payload.readUInt32BE(0);
        this.#pump(f.id, stream);
      } else if (f.kind === CLOSE) {
        this.#streams.delete(f.id);
        stream.socket.end();
      }
    }
  }

  /** The server can take bytes again. */
  drained(): void {
    if (!this.#blocked) return;
    this.#blocked = false;
    for (const [id, stream] of this.#streams) this.#pump(id, stream);
  }

  closeAll(): void {
    for (const stream of this.#streams.values()) stream.socket.destroy();
    this.#streams.clear();
  }

  #send(bytes: Buffer): void {
    if (this.#o.write(bytes) || this.#blocked) return;
    this.#blocked = true;
    for (const stream of this.#streams.values()) stream.socket.pause();
  }

  /** Sends what is pending within this connection's room, then reads more only if there is room left. */
  #pump(id: number, stream: Stream): void {
    while (stream.pending.length && stream.room > 0 && !this.#blocked) {
      const head = stream.pending[0]!;
      const size = Math.min(head.length, stream.room, CHUNK);
      stream.room -= size;
      if (size === head.length) stream.pending.shift();
      else stream.pending[0] = head.subarray(size);
      this.#send(frame(DATA, id, head.subarray(0, size)));
    }
    if (stream.pending.length) return;
    if (stream.ended) {
      if (this.#streams.get(id) === stream) this.#streams.delete(id);
      this.#send(frame(CLOSE, id));
      return;
    }
    if (stream.room > 0 && !this.#blocked) stream.socket.resume();
  }

  #end(id: number, stream: Stream, tellServer: boolean): void {
    this.#streams.delete(id);
    stream.socket.destroy();
    if (tellServer) this.#send(frame(CLOSE, id));
  }

  #open(id: number): void {
    const socket = this.#o.connectGateway?.() ?? connect({ host: '127.0.0.1', port: this.#o.gatewayPort });
    socket.setNoDelay(true);
    const stream: Stream = { socket, room: WINDOW, owed: 0, pending: [], ended: false };
    this.#streams.set(id, stream);
    if (this.#blocked) socket.pause();
    socket.on('data', (data: Buffer) => {
      socket.pause();
      stream.pending.push(data);
      this.#pump(id, stream);
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      if (this.#streams.get(id) !== stream || stream.ended) return;
      stream.ended = true;
      this.#pump(id, stream);
    });
  }
}
