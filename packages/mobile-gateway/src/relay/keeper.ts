import type { ChildProcess } from 'node:child_process';
import type { Socket } from 'node:net';
import type { Logger } from '../state/schedule.js';
import { configuredRelay, relayKey, type RelayConfig } from './config.js';
import { ensureRelayKey } from './key.js';
import type { RelayListener } from './listener.js';
import { SshRelay, type RelayStatus } from './ssh-relay.js';

export interface RelayHost {
  readonly dataPath: string;
  readonly config: { get(key: string): Promise<unknown> };
  readonly log: Logger;
}

export interface RelayKeeperOptions {
  readonly spawn?: (command: string, args: readonly string[]) => ChildProcess;
  readonly connectGateway?: () => Socket;
  readonly keygen?: string;
  readonly backoffMs?: readonly number[];
  readonly now?: () => number;
}

/** What the settings page shows about the relay: its status, a settings problem, or nothing when it is off. */
export type RelayView = RelayStatus | { readonly error: string } | null;

/** What phones need to use the relay line: where to dial, which certificate to pin there, and its name if set. */
export interface RelayRoute {
  readonly host: string;
  readonly port: number;
  readonly fingerprint: string;
  readonly label?: string;
}

/**
 * Starts, restarts and stops the gateway's relay line from the current settings. The running gateway attaches how
 * to open its relay listener; the keeper opens it only while the relay is on.
 */
export class RelayKeeper {
  #open: (() => Promise<RelayListener>) | null = null;
  #listener: RelayListener | null = null;
  #relay: SshRelay | null = null;
  #key = '';
  #label: string | null = null;
  #error: string | null = null;

  constructor(
    private readonly host: RelayHost,
    private readonly options: RelayKeeperOptions = {},
  ) {}

  /** The running gateway: how to open its relay listener. */
  attach(open: () => Promise<RelayListener>): void {
    this.#open = open;
  }

  /** Reads the settings and makes the relay match them; unchanged settings keep the session as it is. */
  async apply(): Promise<void> {
    if (!this.#open) return;
    const read = await configuredRelay(this.host.config);
    const relay: RelayConfig | null = 'relay' in read ? read.relay : null;
    const key = relayKey(relay);
    this.#label = relay?.label ?? null;
    if (this.#relay && key === this.#key) return;
    await this.#stopRelay();
    this.#error = 'error' in read ? read.error : null;
    if (!relay) {
      await this.#closeListener();
      return;
    }
    let keyPath: string;
    try {
      keyPath = (await ensureRelayKey(this.host.dataPath, this.options.keygen)).path;
      this.#listener ??= await this.#open();
    } catch (error) {
      this.#error = '没能准备好中转（钥匙或本机监听口），中转先不开。';
      this.host.log('warn', 'mobile gateway: relay setup failed', { error: String((error as Error)?.message ?? error).slice(0, 200) });
      return;
    }
    this.#key = key;
    this.#relay = new SshRelay({
      config: relay,
      gatewayPort: this.#listener.port,
      keyPath,
      log: this.host.log,
      ...(this.options.spawn && { spawn: this.options.spawn }),
      ...(this.options.connectGateway && { connectGateway: this.options.connectGateway }),
      ...(this.options.backoffMs && { backoffMs: this.options.backoffMs }),
      ...(this.options.now && { now: this.options.now }),
    });
    this.#relay.start();
  }

  /** The gateway is stopping: end the session (the forwarder on the server exits with it) and the listener. */
  async stop(): Promise<void> {
    this.#open = null;
    await this.#stopRelay();
    await this.#closeListener();
    this.#error = null;
  }

  view(): RelayView {
    if (this.#error) return { error: this.#error };
    return this.#relay?.status() ?? null;
  }

  /** Whenever the relay is on and set up (even while it is reconnecting). */
  route(): RelayRoute | null {
    if (!this.#relay || !this.#listener) return null;
    return { ...this.#relay.config.address, fingerprint: this.#listener.fingerprint, ...(this.#label && { label: this.#label }) };
  }

  async #stopRelay(): Promise<void> {
    const relay = this.#relay;
    this.#relay = null;
    this.#key = '';
    await relay?.stop();
  }

  async #closeListener(): Promise<void> {
    const listener = this.#listener;
    this.#listener = null;
    await listener?.close();
  }
}
