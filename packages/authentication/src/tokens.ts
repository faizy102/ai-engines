import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { API_KEY_PREFIX } from '@xy/shared';

/** URL-safe random token with `bytes` bytes of entropy. */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function hmacSha256Hex(value: string, key: string): string {
  return createHmac('sha256', key).update(value, 'utf8').digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export interface GeneratedApiKey {
  /** Full secret, shown to the user exactly once. */
  secret: string;
  /** Non-secret leading characters stored for display. */
  prefix: string;
  /** Peppered hash stored in the database. */
  hash: string;
}

/**
 * API keys are 256-bit random secrets. Because they are high-entropy, a fast keyed hash
 * (HMAC-SHA256 with a server-side pepper) is appropriate: lookups stay O(1) by hash and a
 * leaked database alone is not enough to verify guesses.
 */
export function generateApiKey(pepper: string): GeneratedApiKey {
  const secret = `${API_KEY_PREFIX}${randomToken(32)}`;
  return {
    secret,
    prefix: secret.slice(0, API_KEY_PREFIX.length + 6),
    hash: hashApiKey(secret, pepper),
  };
}

export function hashApiKey(secret: string, pepper: string): string {
  return hmacSha256Hex(secret, pepper);
}

export function looksLikeApiKey(value: string): boolean {
  return value.startsWith(API_KEY_PREFIX) && value.length > API_KEY_PREFIX.length + 20 && value.length < 200;
}
