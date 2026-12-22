import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomInt } from 'node:crypto';
import { b64u, compressKey, expandKey, fromB64u, sha256 } from './keys.ts';

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const SHORT = /(?:^|[^A-Z0-9])CAT[\s\-·–—]?([2-9A-HJKMNP-Z]{4})[\s\-·–—]?([2-9A-HJKMNP-Z]{4})(?:$|[^A-Z0-9])/i;
const OFFLINE = /clowder-f2:\/\/([A-Za-z0-9_-]+)/i;

export interface Invite {
  publicKey: Buffer;
  /** Single-use ticket the inviting home redeems during the handshake. */
  ticket: string;
  relayUrl: string | null;
  name: string;
}

export type InviteInput = { kind: 'short'; code: string } | { kind: 'offline'; invite: Invite };

/** Accepts the code on its own or inside a whole pasted chat message. */
export function readInvite(text: string): InviteInput | null {
  const offline = OFFLINE.exec(text);
  if (offline?.[1]) return { kind: 'offline', invite: decode(fromB64u(offline[1])) };
  const short = SHORT.exec(text);
  if (short?.[1] && short[2]) return { kind: 'short', code: `CAT-${short[1]}-${short[2]}`.toUpperCase() };
  return null;
}

export function newShortCode(): string {
  const chars = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return `CAT-${chars.slice(0, 4)}-${chars.slice(4)}`;
}

export const lookupId = (code: string): string =>
  sha256(`clowder-friend-invite-id-v1|${code}`).subarray(0, 16).toString('hex');

const boxKey = (code: string): Buffer =>
  Buffer.from(hkdfSync('sha256', code, 'clowder-friend-invite-salt-v1', 'clowder-friend-invite-box-v1', 32));
const boxAad = (code: string): Buffer => Buffer.from(`clowder-friend-invite-aad-v1|${lookupId(code)}`);

export function sealInvite(code: string, invite: Invite): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', boxKey(code), nonce).setAAD(boxAad(code));
  return b64u(Buffer.concat([nonce, cipher.update(encode(invite)), cipher.final(), cipher.getAuthTag()]));
}

export function openInvite(code: string, blob: string): Invite {
  const raw = fromB64u(blob);
  const decipher = createDecipheriv('aes-256-gcm', boxKey(code), raw.subarray(0, 12)).setAAD(boxAad(code));
  decipher.setAuthTag(raw.subarray(-16));
  return decode(Buffer.concat([decipher.update(raw.subarray(12, -16)), decipher.final()]));
}

function encode(invite: Invite): string {
  return JSON.stringify({
    k: b64u(compressKey(invite.publicKey)),
    c: invite.ticket,
    ...(invite.relayUrl ? { r: invite.relayUrl } : {}),
    n: invite.name,
  });
}

function decode(raw: Uint8Array): Invite {
  const wire = JSON.parse(Buffer.from(raw).toString('utf8')) as { k?: string; c?: string; r?: string; n?: string };
  if (!wire.k || !wire.c) throw new Error('incomplete invite');
  return { publicKey: expandKey(fromB64u(wire.k)), ticket: wire.c, relayUrl: wire.r ?? null, name: wire.n ?? '' };
}
