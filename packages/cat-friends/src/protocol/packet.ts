import { createCipheriv, createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { b64u, deviceIdOf, fromB64u, type Identity, sha256, verifySignature } from './keys.ts';

export type PacketKind =
  | 'friend_accept'
  | 'friend_cancel'
  | 'friend_reject'
  | 'friend_request'
  /** Travels through the relay's rooms, not from home to home. */
  | 'group_invite'
  /** Up to clowder-ai-air 2.0.50: redeems an invite code. Later versions add by ID and refuse this. */
  | 'handshake'
  | 'message'
  | 'ping'
  | 'reply';

export interface WirePacket {
  v: number;
  kind: PacketKind;
  fromDeviceId: string;
  fromSignPub: string;
  toDeviceId: string;
  ephPub: string;
  nonce: string;
  ts: number;
  ct: string;
  sig: string;
}

export const VERSION = 1;
const MAX_SKEW_SECONDS = 5 * 60;
const MAX_PACKET_BYTES = 256 * 1024;
const TAG_BYTES = 16;

export class PacketError extends Error {}

/** Part of the wire format: homes recognise this text, for example to learn that a request they accept was withdrawn. */
export const NOT_A_FRIEND = 'unknown or unauthorized friend';

const transcript = (p: Omit<WirePacket, 'sig'>): string =>
  ['clowder-friends-v1', p.v, p.kind, p.fromDeviceId, p.fromSignPub, p.toDeviceId, p.ephPub, p.nonce, p.ts, p.ct].join('|');

const aad = (p: Pick<WirePacket, 'kind' | 'fromDeviceId' | 'toDeviceId' | 'nonce'>): Buffer =>
  Buffer.from([p.kind, p.fromDeviceId, p.toDeviceId, p.nonce].join('|'));

const packetKey = (shared: Uint8Array, from: string, to: string, kind: string): Buffer =>
  Buffer.from(hkdfSync('sha256', shared, sha256(`${from}|${to}`), `clowder-friends-v1:${kind}`, 32));

export function sealPacket(from: Identity, toPublicKey: Uint8Array, kind: PacketKind, body: unknown): WirePacket {
  const ephemeral = createECDH('prime256v1');
  ephemeral.generateKeys();
  const toDeviceId = deviceIdOf(toPublicKey);
  const head = {
    v: VERSION,
    kind,
    fromDeviceId: from.deviceId,
    fromSignPub: b64u(from.publicKey),
    toDeviceId,
    ephPub: b64u(ephemeral.getPublicKey()),
    nonce: b64u(randomBytes(12)),
    ts: Math.floor(Date.now() / 1000),
  };
  const key = packetKey(ephemeral.computeSecret(toPublicKey), from.deviceId, toDeviceId, kind);
  const cipher = createCipheriv('aes-256-gcm', key, fromB64u(head.nonce)).setAAD(aad(head));
  const sealed = Buffer.concat([cipher.update(JSON.stringify(body)), cipher.final(), cipher.getAuthTag()]);
  const unsigned = { ...head, ct: b64u(sealed) };
  return { ...unsigned, sig: from.sign(transcript(unsigned)) };
}

export interface OpenedHead {
  fromDeviceId: string;
  fromPublicKey: Buffer;
}

export interface OpenedPacket extends OpenedHead {
  kind: PacketKind;
  body: Record<string, unknown>;
}

type Head = Pick<WirePacket, 'v' | 'toDeviceId' | 'ts' | 'fromSignPub' | 'fromDeviceId' | 'sig'>;

/** What every packet must prove before anything in it is believed: for us, fresh, and signed by the key its sender ID names. */
export function openHead(self: Identity, p: Head, transcript: () => string, expected: Uint8Array | null = null, maxAge = MAX_SKEW_SECONDS): OpenedHead {
  if (!p || typeof p !== 'object' || JSON.stringify(p).length > MAX_PACKET_BYTES) throw new PacketError('invalid packet');
  if (p.v !== VERSION) throw new PacketError('unsupported packet version');
  if (p.toDeviceId !== self.deviceId) throw new PacketError('packet is not for this home');
  if (!(Math.abs(Date.now() / 1000 - p.ts) <= maxAge)) throw new PacketError('packet expired; check both clocks');
  const sender = fromB64u(String(p.fromSignPub));
  if (sender.length !== 65 || deviceIdOf(sender) !== p.fromDeviceId) throw new PacketError('invalid sender');
  if (expected && !sender.equals(expected)) throw new PacketError('unknown sender');
  if (!verifySignature(sender, transcript(), String(p.sig))) throw new PacketError('invalid signature');
  return { fromDeviceId: p.fromDeviceId, fromPublicKey: sender };
}

/** `expected` pins the sender; only a request to become friends may arrive from a key we have not met. */
export function openPacket(self: Identity, packet: unknown, expected: Uint8Array | null, maxAge?: number): OpenedPacket {
  const p = packet as WirePacket;
  const head = openHead(self, p, () => transcript(p), expected, maxAge);
  const sealed = fromB64u(p.ct);
  const key = packetKey(self.agree(fromB64u(p.ephPub)), p.fromDeviceId, p.toDeviceId, p.kind);
  const decipher = createDecipheriv('aes-256-gcm', key, fromB64u(p.nonce)).setAAD(aad(p));
  decipher.setAuthTag(sealed.subarray(-TAG_BYTES));
  const text = Buffer.concat([decipher.update(sealed.subarray(0, -TAG_BYTES)), decipher.final()]).toString('utf8');
  return { ...head, kind: p.kind, body: JSON.parse(text) };
}
