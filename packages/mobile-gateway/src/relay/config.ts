/**
 * The relay line: a second way out besides the Cloudflare tunnel. The gateway keeps an ssh session to a server
 * with a public address; that session carries the gateway's own TLS bytes back to this Mac, and the server only
 * forwards them. The phone pins the gateway's certificate on this line as it does on the LAN.
 */
export interface RelayConfig {
  /** Where phones dial: the server's public address and port. */
  readonly address: { readonly host: string; readonly port: number };
  /** The ssh destination this Mac logs in with (`user@host` or a `~/.ssh/config` alias). */
  readonly ssh: string;
  /** What the phone calls this line (the relay setting `relayLabel`), or null for its own default. */
  readonly label?: string | null;
}

const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
/** Never starts with `-`, so it cannot be read as an ssh option. */
const SSH_TARGET = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}(?:@[A-Za-z0-9][A-Za-z0-9.-]{0,252})?$/;

function text(raw: unknown): string {
  return raw === undefined || raw === null ? '' : String(raw).trim();
}

export function parseRelayAddress(raw: string): RelayConfig['address'] | null {
  const match = /^([^:\s]+):(\d{1,5})$/.exec(raw);
  if (!match) return null;
  const host = match[1]!.toLowerCase();
  const port = Number(match[2]);
  // The forwarder runs without root, so the public port is one it can open: 1024 or above.
  if (!(IPV4.test(host) || HOSTNAME.test(host)) || port < 1024 || port > 65535) return null;
  return { host, port };
}

function switchedOn(raw: unknown): boolean {
  return raw === true || (typeof raw === 'string' && raw.trim().toLowerCase() === 'true');
}

/**
 * The relay is on only when its switch is on and both its settings are filled. A problem here never stops the
 * gateway itself: it is shown on the settings page and the relay stays off.
 */
export async function configuredRelay(config: { get(key: string): Promise<unknown> }): Promise<{ relay: RelayConfig | null } | { error: string }> {
  let enabled: boolean;
  let address: string;
  let ssh: string;
  let label: string;
  try {
    enabled = switchedOn(await config.get('relayEnabled'));
    if (!enabled) return { relay: null };
    address = text(await config.get('relayAddress'));
    ssh = text(await config.get('relayLogin'));
    label = text(await config.get('relayLabel'));
  } catch {
    return { error: '读不到中转的设置，中转先不开。' };
  }
  if (!address || !ssh) return { error: '中转已打开，但「中转地址」和「中转登录」要都填上才会连。' };
  const parsed = parseRelayAddress(address);
  if (!parsed) return { error: `中转地址「${address.slice(0, 80)}」不能用：填「地址:端口」，端口在 1024–65535 之间，例如 203.0.113.10:9443` };
  if (!SSH_TARGET.test(ssh)) return { error: `中转登录「${ssh.slice(0, 80)}」不能用：填 user@host，例如 root@203.0.113.10` };
  // A short name for one line of the phone's settings; anything longer or with control characters is not used.
  const named = label && [...label].length <= 12 && !/[\u0000-\u001f\u007f]/.test(label) ? label : null;
  return { relay: { address: parsed, ssh, label: named } };
}

/** Same settings → same key; a change restarts only the relay. The label is not part of it: renaming the line restarts nothing. */
export function relayKey(relay: RelayConfig | null): string {
  return relay ? `${relay.ssh}|${relay.address.host}:${relay.address.port}` : '';
}
