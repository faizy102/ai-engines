import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionResponse } from '@xy/shared';
import { api, ApiError, buildUrl, setAuthFailureHandler } from './api-client';
import { useSession } from './session-store';

const session = (token: string): SessionResponse => ({
  accessToken: token,
  accessTokenExpiresAt: new Date(Date.now() + 60_000).toISOString(),
  user: { id: '00000000-0000-7000-8000-000000000001', email: 'a@example.com', name: 'A', platformRole: 'USER', createdAt: new Date().toISOString() },
  memberships: [{ organizationId: '00000000-0000-7000-8000-0000000000aa', organizationName: 'Org', organizationSlug: 'org', role: 'OWNER' }],
  activeOrganizationId: '00000000-0000-7000-8000-0000000000aa',
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('api client', () => {
  beforeEach(() => {
    useSession.setState({ status: 'authenticated', accessToken: 'old', memberships: session('old').memberships, activeOrganizationId: '00000000-0000-7000-8000-0000000000aa', user: session('old').user });
  });

  it('sends auth and org headers', async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => json(200, { ok: true }));
    await api.get('/v1/members', { fetchImpl: fetchImpl as typeof fetch });
    const init = fetchImpl.mock.calls[0]![1]!;
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer old');
    expect(headers['X-Organization-Id']).toBe('00000000-0000-7000-8000-0000000000aa');
    expect(init.credentials).toBe('include');
  });

  it('refreshes once on 401 and retries with the new token (single-flight)', async () => {
    let refreshCalls = 0;
    const fetchImpl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith('/v1/auth/refresh')) {
        refreshCalls += 1;
        expect((init?.headers as Record<string, string>)['X-Requested-With']).toBe('xy-web');
        return json(200, session('new'));
      }
      const auth = (init?.headers as Record<string, string>).Authorization;
      return auth === 'Bearer new' ? json(200, { data: [] }) : json(401, { error: { code: 'TOKEN_EXPIRED', message: 'expired' } });
    });
    const [a, b] = await Promise.all([
      api.get<{ data: unknown[] }>('/v1/members', { fetchImpl: fetchImpl as typeof fetch }),
      api.get<{ data: unknown[] }>('/v1/invitations', { fetchImpl: fetchImpl as typeof fetch }),
    ]);
    expect(a).toEqual({ data: [] });
    expect(b).toEqual({ data: [] });
    expect(refreshCalls).toBe(1);
    expect(useSession.getState().accessToken).toBe('new');
  });

  it('clears the session and calls the auth-failure handler when refresh fails', async () => {
    const onFail = vi.fn();
    setAuthFailureHandler(onFail);
    const fetchImpl = vi.fn(async (url: RequestInfo | URL) =>
      String(url).endsWith('/v1/auth/refresh')
        ? json(401, { error: { code: 'UNAUTHENTICATED', message: 'no session' } })
        : json(401, { error: { code: 'TOKEN_EXPIRED', message: 'expired' } }),
    );
    await expect(api.get('/v1/members', { fetchImpl: fetchImpl as typeof fetch })).rejects.toBeInstanceOf(ApiError);
    expect(onFail).toHaveBeenCalledTimes(1);
    expect(useSession.getState().status).toBe('unauthenticated');
    expect(useSession.getState().accessToken).toBeNull();
  });

  it('parses the standard error envelope', async () => {
    const fetchImpl = vi.fn(async () => json(403, { error: { code: 'FORBIDDEN', message: 'Nope', requestId: 'r1' } }));
    await expect(api.get('/v1/members', { fetchImpl: fetchImpl as typeof fetch })).rejects.toMatchObject({
      status: 403,
      code: 'FORBIDDEN',
      message: 'Nope',
      requestId: 'r1',
    });
  });

  it('builds query strings and skips empty values', () => {
    expect(buildUrl('/v1/x', { a: 1, b: '', c: undefined, d: true })).toMatch(/\/v1\/x\?a=1&d=true$/);
  });
});
