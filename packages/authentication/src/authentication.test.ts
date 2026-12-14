import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  generateApiKey,
  hashApiKey,
  hashPassword,
  looksLikeApiKey,
  parseKeyring,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
} from './index';

const key = () => randomBytes(32).toString('base64');

describe('password hashing', () => {
  it('verifies the right password and rejects the wrong one', async () => {
    const h = await hashPassword('correct horse battery');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(h, 'correct horse battery')).toBe(true);
    expect(await verifyPassword(h, 'wrong')).toBe(false);
  });

  it('returns false instead of throwing on a malformed hash', async () => {
    expect(await verifyPassword('not-a-hash', 'x')).toBe(false);
  });
});

describe('secret encryption', () => {
  it('round-trips and produces distinct ciphertexts', () => {
    const ring = parseKeyring(`k1:${key()}`);
    const a = encryptSecret('sk-test-123', ring);
    const b = encryptSecret('sk-test-123', ring);
    expect(a).not.toEqual(b);
    expect(decryptSecret(a, ring)).toBe('sk-test-123');
  });

  it('decrypts with an older key after rotation', () => {
    const old = `k1:${key()}`;
    const ring1 = parseKeyring(old);
    const ct = encryptSecret('secret', ring1);
    const ring2 = parseKeyring(`k2:${key()},${old}`);
    expect(ring2.currentKeyId).toBe('k2');
    expect(decryptSecret(ct, ring2)).toBe('secret');
  });

  it('rejects tampered ciphertext', () => {
    const ring = parseKeyring(`k1:${key()}`);
    const ct = encryptSecret('secret', ring);
    const parts = ct.split(':');
    parts[4] = Buffer.from('tampered').toString('base64url');
    expect(() => decryptSecret(parts.join(':'), ring)).toThrow();
  });

  it('rejects keys of the wrong length', () => {
    expect(() => parseKeyring(`k1:${randomBytes(16).toString('base64')}`)).toThrow(/32 bytes/);
  });
});

describe('API keys', () => {
  it('generates prefixed keys whose hash depends on the pepper', () => {
    const k = generateApiKey('pepper-1');
    expect(looksLikeApiKey(k.secret)).toBe(true);
    expect(k.secret.startsWith(k.prefix)).toBe(true);
    expect(hashApiKey(k.secret, 'pepper-1')).toBe(k.hash);
    expect(hashApiKey(k.secret, 'pepper-2')).not.toBe(k.hash);
  });
});

describe('access tokens', () => {
  const config = { secret: 'x'.repeat(48), ttlSeconds: 60, issuer: 'xy-ai', audience: 'xy-ai-api' };

  it('round-trips claims', async () => {
    const { token } = await signAccessToken({ sub: 'u1', sid: 's1', role: 'USER' }, config);
    const res = await verifyAccessToken(token, config);
    expect(res).toEqual({ ok: true, claims: { sub: 'u1', sid: 's1', role: 'USER' } });
  });

  it('rejects tokens signed with another secret', async () => {
    const { token } = await signAccessToken({ sub: 'u1', sid: 's1', role: 'USER' }, config);
    const res = await verifyAccessToken(token, { ...config, secret: 'y'.repeat(48) });
    expect(res).toEqual({ ok: false, reason: 'invalid' });
  });

  it('reports expiry distinctly', async () => {
    const { token } = await signAccessToken({ sub: 'u1', sid: 's1', role: 'USER' }, { ...config, ttlSeconds: -10 });
    const res = await verifyAccessToken(token, config);
    expect(res).toEqual({ ok: false, reason: 'expired' });
  });
});
