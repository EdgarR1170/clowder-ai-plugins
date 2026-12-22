import { createECDH, createHash, createPrivateKey, createPublicKey, ECDH, type KeyObject, randomBytes, sign, verify } from 'node:crypto';

const CURVE = 'prime256v1';

export const b64u = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
export const fromB64u = (text: string): Buffer => Buffer.from(text.trim(), 'base64url');
export const sha256 = (data: string | Uint8Array): Buffer => createHash('sha256').update(data).digest();
export const newId = (prefix: string): string => prefix + b64u(randomBytes(12));

/** First 8 bytes of SHA-256 over the uncompressed public key, as hex. */
export const deviceIdOf = (publicKey: Uint8Array): string => sha256(publicKey).subarray(0, 8).toString('hex');

/** Eight hex pairs the two owners can read to each other to confirm they reached the right home. */
export const fingerprint = (deviceId: string): string => (deviceId.toUpperCase().match(/.{4}/g) ?? []).join(' · ');

export const compressKey = (raw: Uint8Array): Buffer =>
  ECDH.convertKey(raw, CURVE, undefined, undefined, 'compressed') as Buffer;
export const expandKey = (raw: Uint8Array): Buffer =>
  ECDH.convertKey(raw, CURVE, undefined, undefined, 'uncompressed') as Buffer;

const jwkPoint = (raw: Uint8Array) => ({
  kty: 'EC',
  crv: 'P-256',
  x: b64u(raw.subarray(1, 33)),
  y: b64u(raw.subarray(33, 65)),
});

/** One long-lived P-256 key: it signs envelopes and receives the ephemeral key agreement. */
export class Identity {
  readonly publicKey: Buffer;
  readonly deviceId: string;
  readonly #secret: Buffer;
  readonly #signing: KeyObject;

  constructor(secret: Uint8Array) {
    const ecdh = createECDH(CURVE);
    ecdh.setPrivateKey(secret);
    this.#secret = Buffer.from(secret);
    this.publicKey = ecdh.getPublicKey();
    this.deviceId = deviceIdOf(this.publicKey);
    this.#signing = createPrivateKey({ key: { ...jwkPoint(this.publicKey), d: b64u(padded(secret)) }, format: 'jwk' });
  }

  static generate(): Identity {
    const ecdh = createECDH(CURVE);
    ecdh.generateKeys();
    return new Identity(padded(ecdh.getPrivateKey()));
  }

  exportSecret(): string {
    return b64u(padded(this.#secret));
  }

  sign(message: string): string {
    return b64u(sign('sha256', Buffer.from(message), { key: this.#signing, dsaEncoding: 'ieee-p1363' }));
  }

  agree(peerPublicKey: Uint8Array): Buffer {
    const ecdh = createECDH(CURVE);
    ecdh.setPrivateKey(this.#secret);
    return ecdh.computeSecret(peerPublicKey);
  }
}

/** Private scalars can come back without leading zeroes; JWK and storage need all 32 bytes. */
function padded(secret: Uint8Array): Buffer {
  const out = Buffer.alloc(32);
  Buffer.from(secret).copy(out, 32 - secret.length);
  return out;
}

export function verifySignature(publicKey: Uint8Array, message: string, signature: string): boolean {
  const raw = fromB64u(signature);
  if (raw.length !== 64) return false;
  const key = createPublicKey({ key: jwkPoint(publicKey), format: 'jwk' });
  return verify('sha256', Buffer.from(message), { key, dsaEncoding: 'ieee-p1363' }, raw);
}
