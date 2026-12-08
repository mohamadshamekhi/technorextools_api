import { createPublicKey, verify, type KeyObject } from 'node:crypto';

/**
 * Torob's published EdDSA (ed25519) public key — Torob-Sync `torob_api_token_guide.md`.
 * Every product-API request carries a JWT signed with the matching private key.
 */
export const TOROB_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAt6Mu4T0pBORY11W+QeM35UsmLO3vsf+6yKpFDEImFk0=
-----END PUBLIC KEY-----`;

export const torobPublicKey = (): KeyObject => createPublicKey(TOROB_PUBLIC_KEY_PEM);

export type TokenCheck = { ok: true } | { ok: false; reason: string };

interface VerifyOptions {
  key: KeyObject;
  /** Expected `aud` — this API's public hostname. */
  audience: string;
  nowSec: number;
  /** Clock-skew tolerance for `exp` / `nbf`. */
  leewaySec?: number;
}

/**
 * The token guide calls `X-Torob-Token` a "base64 encoded JWT string": accept the raw
 * JWT and, failing that, the JWT wrapped once more in base64. The signature is checked
 * either way, so this widens parsing only, never trust.
 */
export function unwrapTorobToken(raw: string): string {
  const token = raw.trim().replace(/^Bearer\s+/i, '');
  if (token.split('.').length === 3) return token;
  try {
    const decoded = Buffer.from(token, 'base64').toString('utf8').trim();
    return decoded.split('.').length === 3 ? decoded : token;
  } catch {
    return token;
  }
}

function decodeJson(segment: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Verifies a Torob JWT without a JWT library (`jsonwebtoken` has no EdDSA):
 * signature over `header.payload` with ed25519, then `exp` (required), `nbf`
 * and `aud`. Never throws; the reason is for server logs only.
 */
export function verifyTorobToken(token: string, opts: VerifyOptions): TokenCheck {
  const leeway = opts.leewaySec ?? 30;
  const parts = unwrapTorobToken(token).split('.');
  if (parts.length !== 3) return { ok: false, reason: 'malformed token' };
  const [headerSeg, payloadSeg, signatureSeg] = parts as [string, string, string];

  const header = decodeJson(headerSeg);
  if (!header || header.alg !== 'EdDSA') return { ok: false, reason: 'unsupported alg' };
  const payload = decodeJson(payloadSeg);
  if (!payload) return { ok: false, reason: 'malformed payload' };

  let valid = false;
  try {
    valid = verify(
      null,
      Buffer.from(`${headerSeg}.${payloadSeg}`),
      opts.key,
      Buffer.from(signatureSeg, 'base64url'),
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: 'bad signature' };

  const { exp, nbf, aud } = payload;
  if (typeof exp !== 'number') return { ok: false, reason: 'exp missing' };
  if (opts.nowSec > exp + leeway) return { ok: false, reason: 'expired' };
  if (nbf !== undefined && (typeof nbf !== 'number' || opts.nowSec < nbf - leeway)) {
    return { ok: false, reason: 'not yet valid' };
  }
  const audiences = Array.isArray(aud) ? aud : [aud];
  if (!audiences.includes(opts.audience)) return { ok: false, reason: 'audience mismatch' };
  return { ok: true };
}
