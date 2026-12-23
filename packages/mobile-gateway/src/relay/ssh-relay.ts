import { spawn, type ChildProcess } from 'node:child_process';
import type { Socket } from 'node:net';
import type { Logger } from '../state/schedule.js';
import type { RelayConfig } from './config.js';
import { FORWARDER_SHA256, sniFor } from './forwarder.js';
import { MuxBridge } from './mux.js';

export type RelayState = 'connecting' | 'up' | 'retrying' | 'stopped';

export interface RelayStatus {
  readonly state: RelayState;
  /** `host:port` phones dial. */
  readonly address: string;
  /** Why it is not up (or what is off while up), in a line the settings page can show. */
  readonly message: string | null;
  /** When the current state began (ms since epoch). */
  readonly since: number;
  /** Seconds until the next try, while retrying. */
  readonly retryInSeconds: number | null;
}

type Spawn = (command: string, args: readonly string[]) => ChildProcess;

export interface SshRelayOptions {
  readonly config: RelayConfig;
  /** The gateway's relay listener on this Mac; each relayed connection is handed to `127.0.0.1:<it>`. */
  readonly gatewayPort: number;
  /** The relay's own login key (see key.ts). */
  readonly keyPath: string;
  readonly log: Logger;
  readonly spawn?: Spawn;
  readonly connectGateway?: () => Socket;
  readonly now?: () => number;
  /** Waits before each retry; the last repeats. Reset after the line has stayed up for `steadyMs`. */
  readonly backoffMs?: readonly number[];
  readonly steadyMs?: number;
}

const BACKOFF_MS = [2_000, 5_000, 15_000, 30_000, 60_000];
/** What ssh asks to run; only ever reached when the server's key line lacks its `command="…"` pin. */
export const UNPINNED_SENTINEL = 'catcafe-relay-key-is-not-pinned';
const STEADY_MS = 60_000;
const STOP_GRACE_MS = 3_000;

/**
 * Keeps one ssh session to the relay server while the gateway runs and the relay is switched on. The server side
 * is the forwarder (forwarder.ts); its connections come back over this session's stdin/stdout (mux.ts). When the
 * session ends for any reason it is opened again after a growing wait; stop() ends it for good, and the forwarder
 * on the server exits with it.
 */
export class SshRelay {
  readonly #o: SshRelayOptions;
  readonly #now: () => number;
  #child: ChildProcess | null = null;
  #bridge: MuxBridge | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #attempt = 0;
  #upAt: number | null = null;
  #lastError: string | null = null;
  #stopped = false;
  #status: RelayStatus;

  constructor(options: SshRelayOptions) {
    this.#o = options;
    this.#now = options.now ?? Date.now;
    this.#status = this.#make('stopped', null);
  }

  get config(): RelayConfig {
    return this.#o.config;
  }

  status(): RelayStatus {
    return this.#status;
  }

  start(): void {
    this.#stopped = false;
    this.#connect();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    const child = this.#child;
    this.#child = null;
    this.#bridge?.closeAll();
    this.#bridge = null;
    this.#status = this.#make('stopped', null);
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    child.stdin?.end();
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), STOP_GRACE_MS);
    await exited;
    clearTimeout(timer);
  }

  /**
   * The ssh arguments: the relay key only, no terminal, no password prompt, and no forwarding of any kind (the
   * connections ride the session itself). The server's key line pins what runs; the command sent here is a name
   * that exists nowhere, so a key added without that pin fails at once instead of opening a shell.
   */
  args(): string[] {
    const { config, keyPath } = this.#o;
    return [
      '-T',
      '-i', keyPath,
      '-o', 'IdentitiesOnly=yes',
      '-o', 'BatchMode=yes',
      '-o', 'ClearAllForwardings=yes',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=3',
      '-o', 'ConnectTimeout=10',
      '-o', 'ControlMaster=no',
      '-o', 'ControlPath=none',
      '--', config.ssh,
      UNPINNED_SENTINEL,
    ];
  }

  #make(state: RelayState, message: string | null, retryInSeconds: number | null = null): RelayStatus {
    const { host, port } = this.#o.config.address;
    return { state, address: `${host}:${port}`, message, since: this.#now(), retryInSeconds };
  }

  #connect(): void {
    if (this.#stopped) return;
    this.#timer = null;
    this.#lastError = null;
    this.#status = this.#make('connecting', null);
    let child: ChildProcess;
    try {
      child = (this.#o.spawn ?? defaultSpawn)('/usr/bin/ssh', this.args());
    } catch (error) {
      this.#ended(`ssh 启动失败：${String((error as Error)?.message ?? error)}`);
      return;
    }
    this.#child = child;
    const bridge = new MuxBridge({
      gatewayPort: this.#o.gatewayPort,
      ...(this.#o.connectGateway && { connectGateway: this.#o.connectGateway }),
      write: (bytes) => child.stdin?.write(bytes) ?? false,
      onNote: (note) => this.#note(note),
    });
    this.#bridge = bridge;
    child.stdin?.on('drain', () => bridge.drained());
    child.stdin?.on('error', () => {});
    child.stdout?.on('data', (chunk: Buffer) => {
      try {
        bridge.receive(chunk);
      } catch (error) {
        this.#lastError = '中转服务器回来的不是转发程序的数据（钥匙那一行可能不对）';
        this.#o.log('warn', 'mobile gateway: relay stream not understood', { error: String((error as Error).message).slice(0, 200) });
        child.kill('SIGTERM');
      }
    });
    let err = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      err = (err + chunk).slice(-4096);
      const lines = err.split('\n').map((l) => l.trim()).filter(Boolean);
      const last = lines.at(-1);
      if (last) this.#lastError = last.includes(UNPINNED_SENTINEL) ? '中转服务器上这把钥匙没按设置页那一行加（少了 command=…），没有放行' : last.slice(0, 300);
    });
    child.on('error', (error) => {
      this.#lastError = `ssh 启动失败：${String(error.message)}`.slice(0, 300);
    });
    child.on('exit', (code, signal) => {
      if (this.#child !== child) return;
      this.#child = null;
      bridge.closeAll();
      if (this.#bridge === bridge) this.#bridge = null;
      this.#ended(this.#lastError ?? `ssh 退出（${signal ?? code}）`);
    });
  }

  #note(note: Record<string, unknown>): void {
    if (typeof note.listening === 'number') {
      this.#upAt = this.#now();
      this.#attempt = 0;
      const sameProgram = note.sha256 === FORWARDER_SHA256;
      const sniWanted = sniFor(this.#o.config.address.host) !== '-';
      const notes: string[] = [];
      if (!sameProgram) notes.push('中转服务器上的转发程序和这边的版本不一样：按设置页「中转钥匙」重新装一次');
      if (sniWanted && note.sni !== true) notes.push('中转服务器没有按域名检查连接：按设置页「中转钥匙」重新换钥匙那一行');
      this.#status = this.#make('up', notes.length ? notes.join('；') : null);
      this.#o.log('info', 'mobile gateway: relay up', { address: this.#status.address, version: note.version, sameProgram, sni: note.sni === true });
    } else if (note.blocked && typeof note.blocked === 'object') {
      // Counts only: how many connections the server turned away, by reason, since the session began.
      this.#o.log('info', 'mobile gateway: relay turned away', { address: this.#status.address, ...(note.blocked as Record<string, unknown>) });
    } else if (typeof note.error === 'string') {
      this.#lastError = note.error.slice(0, 300);
    }
  }

  #ended(reason: string): void {
    if (this.#stopped) return;
    const wasUp = this.#status.state === 'up';
    if (this.#upAt !== null && this.#now() - this.#upAt >= (this.#o.steadyMs ?? STEADY_MS)) this.#attempt = 0;
    this.#upAt = null;
    const backoff = this.#o.backoffMs ?? BACKOFF_MS;
    const wait = backoff[Math.min(this.#attempt, backoff.length - 1)]!;
    this.#attempt += 1;
    this.#status = this.#make('retrying', reason, Math.ceil(wait / 1000));
    // Every drop is logged; repeated failures only on the first try and when the wait reaches its longest.
    if (wasUp || this.#attempt === 1 || wait === backoff.at(-1)) {
      this.#o.log('warn', 'mobile gateway: relay down', { address: this.#status.address, reason, retryInMs: wait });
    }
    this.#timer = setTimeout(() => this.#connect(), wait);
    this.#timer.unref?.();
  }
}

function defaultSpawn(command: string, args: readonly string[]): ChildProcess {
  // stdin stays open: the forwarder on the server lives exactly as long as it.
  return spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
}
