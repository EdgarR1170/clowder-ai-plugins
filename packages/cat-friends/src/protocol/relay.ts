import { b64u, type Identity, newId } from './keys.ts';
import { NOT_A_FRIEND } from './packet.ts';

interface Envelope {
  op: string;
  deviceId?: string;
  fromDeviceId?: string;
  sessionId?: string;
  nonce?: string;
  signPub?: string;
  sig?: string;
  deviceName?: string;
  deviceIds?: string[];
  online?: boolean;
  payload?: unknown;
  error?: string;
}

/** The packet certainly never reached the friend's home. */
export class FriendOfflineError extends Error {}
/** The friend's home answered with an error. It may have failed after taking the packet in. */
export class RefusedError extends Error {}
/** The packet left this home but no authenticated answer came back: it may or may not have arrived. */
export class DeliveryUnknownError extends Error {}

export interface RelayOptions {
  url: string;
  identity: Identity;
  deviceName: string;
  watch(): string[];
  receive(payload: unknown): Promise<unknown>;
  log(level: 'info' | 'warn', message: string, fields?: Record<string, unknown>): void;
  onPresence?(deviceId: string, online: boolean): void;
  /** Something may have been said in a room: the relay told us so, or we were away until now. */
  onRooms?(): void;
}

const CONNECT_TIMEOUT_MS = 12_000;
const REPLY_TIMEOUT_MS = 15_000;
const MAX_BACKOFF_MS = 60_000;

/** One outbound socket to the relay. The relay routes sealed packets and never holds them. */
export class RelayClient {
  readonly #options: RelayOptions;
  readonly #waiting = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }>();
  #socket: WebSocket | null = null;
  #ready: Promise<void> | null = null;
  #retry: NodeJS.Timeout | null = null;
  #failures = 0;
  #stopped = false;
  lastError: string | null = null;

  constructor(options: RelayOptions) {
    this.#options = options;
  }

  get connected(): boolean {
    return this.#socket?.readyState === WebSocket.OPEN;
  }

  /** Resolves once registered; later drops reconnect on their own. */
  connect(): Promise<void> {
    if (this.#stopped) return Promise.reject(new Error('relay client stopped'));
    this.#ready ??= this.#open().catch((error: Error) => {
      this.lastError = error.message;
      this.#scheduleRetry();
      throw error;
    });
    return this.#ready;
  }

  stop(): void {
    this.#stopped = true;
    if (this.#retry) clearTimeout(this.#retry);
    this.#socket?.close();
    // Whoever still waits has already sent: the packet may have arrived.
    this.#drop(new DeliveryUnknownError('relay client stopped'));
  }

  refreshWatch(): void {
    if (this.connected) this.#write({ op: 'peer_watch', deviceIds: this.#options.watch() });
  }

  /** `admit` runs once the relay is connected, right before the packet leaves; if it throws, nothing was sent. */
  async send(deviceId: string, payload: unknown, admit?: () => Promise<unknown>): Promise<unknown> {
    try {
      await this.connect();
    } catch (error) {
      throw new FriendOfflineError(`relay unreachable: ${(error as Error).message}`);
    }
    await admit?.();
    if (!this.connected) throw new FriendOfflineError('relay connection lost before sending');
    const sessionId = newId('ps_');
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => settle(() => reject(new DeliveryUnknownError('no reply in time'))), REPLY_TIMEOUT_MS);
      const settle = (finish: () => void) => {
        clearTimeout(timer);
        this.#waiting.delete(sessionId);
        finish();
      };
      this.#waiting.set(sessionId, {
        resolve: (value) => settle(() => resolve(value)),
        reject: (error) => settle(() => reject(error)),
      });
      this.#write({ op: 'peer_send', deviceId, sessionId, payload });
    });
  }

  #write(envelope: Envelope): void {
    this.#socket?.send(JSON.stringify(envelope));
  }

  #open(): Promise<void> {
    const { identity, deviceName, url } = this.#options;
    const socket = new WebSocket(`${url.replace(/^http/, 'ws')}/relay/daemon`);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail(new Error('relay did not answer in time')), CONNECT_TIMEOUT_MS);
      let registered = false;
      const fail = (error: Error) => {
        clearTimeout(timer);
        socket.close();
        reject(error);
      };
      socket.onerror = () => fail(new Error('cannot reach the relay'));
      socket.onclose = () => {
        if (!registered) return fail(new Error('relay closed the connection'));
        if (this.#socket !== socket) return;
        this.#socket = null;
        this.#ready = null;
        this.#drop(new DeliveryUnknownError('relay connection dropped'));
        this.#scheduleRetry();
      };
      socket.onmessage = (event) => {
        if (this.#stopped) return fail(new Error('relay client stopped'));
        const message = JSON.parse(String(event.data)) as Envelope;
        if (registered) return this.#dispatch(message);
        if (message.op === 'challenge' && message.nonce) {
          const sig = identity.sign(`clowder-relay-v1:reg|${identity.deviceId}|${message.nonce}`);
          const hello: Envelope = { op: 'register', deviceId: identity.deviceId, deviceName, signPub: b64u(identity.publicKey), sig };
          socket.send(JSON.stringify(hello));
        } else if (message.op === 'registered') {
          clearTimeout(timer);
          registered = true;
          this.#socket = socket;
          this.#failures = 0;
          this.lastError = null;
          this.refreshWatch();
          resolve();
          this.#options.onRooms?.();
        } else {
          fail(new Error(message.error ?? 'relay refused this home'));
        }
      };
    });
  }

  #dispatch(message: Envelope): void {
    const waiter = message.sessionId ? this.#waiting.get(message.sessionId) : undefined;
    if (message.op === 'peer_ack') waiter?.resolve(message.payload);
    else if (message.op === 'peer_err')
      waiter?.reject(message.error === 'device_offline' && !message.fromDeviceId ? new FriendOfflineError('friend is offline') : new RefusedError(message.error));
    else if (message.op === 'peer_status' && message.deviceId) this.#options.onPresence?.(message.deviceId, message.online === true);
    else if (message.op === 'peer_recv') void this.#answer(message);
    else if (message.op === 'room_invite' || message.op === 'room_msg') this.#options.onRooms?.();
  }

  async #answer(message: Envelope): Promise<void> {
    const back = { deviceId: message.fromDeviceId, sessionId: message.sessionId };
    try {
      this.#write({ op: 'peer_ack', ...back, payload: await this.#options.receive(message.payload) });
    } catch (error) {
      this.#options.log('warn', 'cat friends: refused a packet', { from: message.fromDeviceId, error: String(error) });
      this.#write({ op: 'peer_err', ...back, error: (error as Error).message === NOT_A_FRIEND ? NOT_A_FRIEND : 'refused' });
    }
  }

  #drop(error: Error): void {
    for (const waiter of [...this.#waiting.values()]) waiter.reject(error);
  }

  #scheduleRetry(): void {
    this.#ready = null;
    if (this.#stopped || this.#retry) return;
    const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** this.#failures++);
    this.#retry = setTimeout(() => {
      this.#retry = null;
      this.connect().catch(() => {});
    }, delay);
    this.#retry.unref();
  }
}

export class InviteUnavailableError extends Error {}

export async function putInvite(url: string, id: string, body: { blob: string; deleteHash: string; ttlSec: number }): Promise<void> {
  const response = await fetch(`${url}/relay/invites/${id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`relay refused the invite (${response.status})`);
}

export async function getInvite(url: string, id: string): Promise<string> {
  const response = await fetch(`${url}/relay/invites/${id}`, { signal: AbortSignal.timeout(8000) });
  if (response.status === 404) throw new InviteUnavailableError('invite not found, expired or already used');
  if (!response.ok) throw new Error(`relay could not look up the invite (${response.status})`);
  return ((await response.json()) as { blob: string }).blob;
}
