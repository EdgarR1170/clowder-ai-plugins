import { b64u, type Identity } from './keys.ts';
import { type OpenedHead, openHead, PacketError, VERSION } from './packet.ts';

type CardKind = 'card_lookup' | 'card_reply';

/** Signed but not sealed: it only carries a public key, and asks whoever owns an ID to prove it. */
export interface CardPacket {
  v: number;
  kind: CardKind;
  fromDeviceId: string;
  fromSignPub: string;
  toDeviceId: string;
  nonce: string;
  ts: number;
  sig: string;
}

const transcript = (p: Omit<CardPacket, 'sig'>): string =>
  ['clowder-friends-card-v1', p.v, p.kind, p.fromDeviceId, p.fromSignPub, p.toDeviceId, p.nonce, p.ts].join('|');

export function signCard(from: Identity, toDeviceId: string, kind: CardKind, nonce: string): CardPacket {
  const unsigned = {
    v: VERSION,
    kind,
    fromDeviceId: from.deviceId,
    fromSignPub: b64u(from.publicKey),
    toDeviceId,
    nonce,
    ts: Math.floor(Date.now() / 1000),
  };
  return { ...unsigned, sig: from.sign(transcript(unsigned)) };
}

/** An ID is the hash of its key, so a valid answer proves the key belongs to it. The relay is not trusted for this. */
export function openCard(self: Identity, packet: unknown, kind: CardKind, asked?: { deviceId: string; nonce: string }): OpenedHead & { nonce: string } {
  const p = packet as CardPacket;
  const head = openHead(self, p, () => transcript(p));
  if (p.kind !== kind || typeof p.nonce !== 'string' || !p.nonce) throw new PacketError('unexpected card packet');
  if (asked && (p.fromDeviceId !== asked.deviceId || p.nonce !== asked.nonce)) throw new PacketError('answer to another question');
  return { ...head, nonce: p.nonce };
}

/** 猫咖号: the device ID in groups of four. Permanent, and safe to post in a chat. */
export const friendIdOf = (deviceId: string): string => (deviceId.toUpperCase().match(/.{4}/g) ?? []).join('-');

const GROUPED = /(?<![0-9a-f])[0-9a-f]{4}(?:[\s\-·–—]+[0-9a-f]{4}){3}(?![0-9a-f])/i;
const PLAIN = /(?<![0-9a-z])[0-9a-f]{16}(?![0-9a-z])/i;

/** Accepts the ID on its own or inside a whole pasted chat message. Returns the device ID. */
export function readFriendId(text: string): string | null {
  const found = GROUPED.exec(text) ?? PLAIN.exec(text);
  return found ? found[0].replace(/[^0-9a-f]/gi, '').toLowerCase() : null;
}
