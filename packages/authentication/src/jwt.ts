import { errors, jwtVerify, SignJWT } from 'jose';
import type { PlatformRole } from '@xy/shared';

export interface AccessTokenClaims {
  /** User id. */
  sub: string;
  /** Refresh-token family id; revoking the family invalidates its access tokens. */
  sid: string;
  role: PlatformRole;
}

export interface AccessTokenConfig {
  secret: string;
  ttlSeconds: number;
  issuer: string;
  audience: string;
}

const encoder = new TextEncoder();

export async function signAccessToken(
  claims: AccessTokenClaims,
  config: AccessTokenConfig,
): Promise<{ token: string; expiresAt: Date }> {
  const now = Math.floor(Date.now() / 1000);
  const exp = now + config.ttlSeconds;
  const token = await new SignJWT({ sid: claims.sid, role: claims.role })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(claims.sub)
    .setIssuer(config.issuer)
    .setAudience(config.audience)
    .setIssuedAt(now)
    .setExpirationTime(exp)
    .sign(encoder.encode(config.secret));
  return { token, expiresAt: new Date(exp * 1000) };
}

export type VerifyResult =
  | { ok: true; claims: AccessTokenClaims }
  | { ok: false; reason: 'expired' | 'invalid' };

export async function verifyAccessToken(token: string, config: AccessTokenConfig): Promise<VerifyResult> {
  try {
    const { payload } = await jwtVerify(token, encoder.encode(config.secret), {
      issuer: config.issuer,
      audience: config.audience,
      algorithms: ['HS256'],
    });
    if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string') {
      return { ok: false, reason: 'invalid' };
    }
    const role = payload.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'USER';
    return { ok: true, claims: { sub: payload.sub, sid: payload.sid, role } };
  } catch (err) {
    if (err instanceof errors.JWTExpired) return { ok: false, reason: 'expired' };
    return { ok: false, reason: 'invalid' };
  }
}
