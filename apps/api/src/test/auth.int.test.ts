import { sha256Hex } from '@xy/authentication';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cookieFrom, createTestApp, PASSWORD, register, uniqueEmail, type TestContext } from './harness';

let t: TestContext;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t?.close();
});

const CSRF = { 'x-requested-with': 'xy-web' };

function refresh(cookie: string, headers: Record<string, string> = CSRF) {
  return t.app.inject({ method: 'POST', url: '/v1/auth/refresh', headers: { ...headers, cookie } });
}

describe('registration and login', () => {
  it('creates a user, an organization they own and an httpOnly refresh cookie scoped to /v1/auth', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/v1/auth/register',
      payload: { name: 'Reg', email: uniqueEmail('reg'), password: PASSWORD, organizationName: 'Reg Org' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.memberships).toEqual([expect.objectContaining({ role: 'OWNER', organizationName: 'Reg Org' })]);
    expect(body.activeOrganizationId).toBe(body.memberships[0].organizationId);
    const setCookie = String(res.headers['set-cookie']);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Path=\/v1\/auth/);
    expect(setCookie).toMatch(/SameSite=Strict/i);
    expect(res.body).not.toMatch(/argon2|passwordHash/);
  });

  it('rejects duplicate emails, weak passwords and wrong credentials', async () => {
    const email = uniqueEmail('dup');
    const payload = { name: 'Dup', email, password: PASSWORD, organizationName: 'Dup Org' };
    expect((await t.app.inject({ method: 'POST', url: '/v1/auth/register', payload })).statusCode).toBe(200);
    const again = await t.app.inject({ method: 'POST', url: '/v1/auth/register', payload });
    expect(again.statusCode).toBe(409);

    const weak = await t.app.inject({ method: 'POST', url: '/v1/auth/register', payload: { ...payload, email: uniqueEmail('weak'), password: 'short' } });
    expect(weak.statusCode).toBe(400);
    expect(weak.json().error.code).toBe('VALIDATION_ERROR');

    const bad = await t.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email, password: 'WrongPassword123!' } });
    expect(bad.statusCode).toBe(401);
    expect(bad.json().error.code).toBe('INVALID_CREDENTIALS');
    // Unknown accounts get the identical error (no user enumeration).
    const unknown = await t.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email: uniqueEmail('nobody'), password: PASSWORD } });
    expect(unknown.json().error.code).toBe('INVALID_CREDENTIALS');

    const ok = await t.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { email, password: PASSWORD } });
    expect(ok.statusCode).toBe(200);
  });

  it('requires a valid bearer token', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/v1/auth/me' })).statusCode).toBe(401);
    const forged = await t.app.inject({ method: 'GET', url: '/v1/auth/me', headers: { authorization: 'Bearer not-a-jwt' } });
    expect(forged.statusCode).toBe(401);
  });
});

describe('refresh token rotation', () => {
  it('requires the CSRF header and issues a new token on each refresh', async () => {
    const s = await register(t.app, 'rot');
    expect((await refresh(s.refreshCookie, {})).statusCode).toBe(403);

    const first = await refresh(s.refreshCookie);
    expect(first.statusCode).toBe(200);
    const next = cookieFrom(first);
    expect(next).not.toBe(s.refreshCookie);

    // Replaying the old token inside the grace window (two tabs racing) fails without killing the session.
    expect((await refresh(s.refreshCookie)).statusCode).toBe(401);
    expect((await refresh(next)).statusCode).toBe(200);
  });

  it('revokes the whole session family when a rotated token is replayed later', async () => {
    const s = await register(t.app, 'reuse');
    const rotated = await refresh(s.refreshCookie);
    const current = cookieFrom(rotated);
    const currentAccess = rotated.json().accessToken as string;

    // Pretend the original token was rotated 20s ago, i.e. outside the benign-race window.
    const raw = decodeURIComponent(s.refreshCookie.slice('xy_rt='.length));
    await t.deps.db.refreshToken.update({ where: { tokenHash: sha256Hex(raw) }, data: { rotatedAt: new Date(Date.now() - 20_000) } });

    expect((await refresh(s.refreshCookie)).statusCode).toBe(401);
    // The attacker's (or victim's) newer token is dead too, and so is its access token.
    expect((await refresh(current)).statusCode).toBe(401);
    const me = await t.app.inject({ method: 'GET', url: '/v1/auth/me', headers: { authorization: `Bearer ${currentAccess}` } });
    expect(me.statusCode).toBe(401);

    const audit = await t.deps.db.auditLog.findFirst({ where: { action: 'auth.refresh_token_reuse_detected', actorUserId: s.userId } });
    expect(audit).not.toBeNull();
  });

  it('logout revokes the session', async () => {
    const s = await register(t.app, 'logout');
    const out = await t.app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { ...CSRF, cookie: s.refreshCookie } });
    expect(out.statusCode).toBe(200);
    expect((await refresh(s.refreshCookie)).statusCode).toBe(401);
    const me = await t.app.inject({ method: 'GET', url: '/v1/auth/me', headers: { authorization: `Bearer ${s.token}` } });
    expect(me.statusCode).toBe(401);
  });
});
