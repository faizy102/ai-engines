import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addMember, asMemberOf, createTestApp, register, type Session, type TestContext } from './harness';

let t: TestContext;
let alpha: Session;
let beta: Session;
let alphaConversationId: string;

beforeAll(async () => {
  t = await createTestApp();
  alpha = await register(t.app, 'alpha');
  beta = await register(t.app, 'beta');
  const res = await t.app.inject({ method: 'POST', url: '/v1/conversations', headers: alpha.headers, payload: { title: 'Alpha secret plans' } });
  expect(res.statusCode).toBe(200);
  alphaConversationId = res.json().id;
});
afterAll(async () => {
  await t?.close();
});

describe('tenant isolation', () => {
  it('requires an organization to be selected for tenant routes', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/v1/conversations', headers: { authorization: alpha.headers.authorization! } });
    expect(res.json().error.code).toBe('ORGANIZATION_REQUIRED');
  });

  it('does not let another organization read, list or modify a conversation', async () => {
    const get = await t.app.inject({ method: 'GET', url: `/v1/conversations/${alphaConversationId}`, headers: beta.headers });
    expect(get.statusCode).toBe(404);
    const patch = await t.app.inject({ method: 'PATCH', url: `/v1/conversations/${alphaConversationId}`, headers: beta.headers, payload: { title: 'pwned' } });
    expect(patch.statusCode).toBe(404);
    const list = await t.app.inject({ method: 'GET', url: '/v1/conversations', headers: beta.headers });
    expect(list.json().data.map((c: { id: string }) => c.id)).not.toContain(alphaConversationId);
  });

  it('rejects an organization header for an organization the user does not belong to', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/v1/conversations', headers: asMemberOf(beta, alpha.orgId) });
    expect(res.statusCode).toBe(403);
  });

  it('keeps conversations private between members of the same organization', async () => {
    const colleague = await register(t.app, 'colleague');
    await addMember(t.deps, alpha.orgId, colleague.userId, 'ADMIN');
    const res = await t.app.inject({ method: 'GET', url: `/v1/conversations/${alphaConversationId}`, headers: asMemberOf(colleague, alpha.orgId) });
    expect(res.statusCode).toBe(404);
  });

  it('gives super admins no implicit access to organization data', async () => {
    const admin = await register(t.app, 'platform-admin');
    await t.deps.db.user.update({ where: { id: admin.userId }, data: { platformRole: 'SUPER_ADMIN' } });
    const conv = await t.app.inject({ method: 'GET', url: '/v1/conversations', headers: asMemberOf(admin, alpha.orgId) });
    expect(conv.statusCode).toBe(403);
    // ...but they do get the platform monitoring view, which regular users do not.
    const mon = await t.app.inject({ method: 'GET', url: '/v1/admin/monitoring', headers: { authorization: `Bearer ${admin.token}` } });
    expect(mon.statusCode).toBe(200);
    const denied = await t.app.inject({ method: 'GET', url: '/v1/admin/monitoring', headers: { authorization: `Bearer ${alpha.token}` } });
    expect(denied.statusCode).toBe(403);
  });

  it('only lists models visible to the organization', async () => {
    const provider = await t.deps.db.aiProvider.create({
      data: { organizationId: alpha.orgId, name: 'Alpha private', type: 'OLLAMA', baseUrl: 'https://ollama.alpha.example', isSelfHosted: true },
    });
    await t.deps.db.aiModel.create({
      data: { providerId: provider.id, organizationId: alpha.orgId, name: 'alpha-only:1b', alias: 'alpha-only', displayName: 'Alpha only', capabilities: ['chat'] },
    });
    const names = async (s: Session) =>
      ((await t.app.inject({ method: 'GET', url: '/v1/ai-models', headers: s.headers })).json().data as Array<{ alias: string }>).map((m) => m.alias);
    expect(await names(alpha)).toContain('alpha-only');
    expect(await names(beta)).not.toContain('alpha-only');
    const cross = await t.app.inject({ method: 'GET', url: `/v1/ai-providers/${provider.id}`, headers: beta.headers });
    expect(cross.statusCode).toBe(404);
  });
});

describe('role-based access control', () => {
  it('enforces role permissions inside an organization', async () => {
    const viewer = await register(t.app, 'viewer');
    const member = await register(t.app, 'member');
    await addMember(t.deps, alpha.orgId, viewer.userId, 'VIEWER');
    await addMember(t.deps, alpha.orgId, member.userId, 'MEMBER');

    // Viewers cannot chat.
    const chat = await t.app.inject({ method: 'POST', url: '/v1/conversations', headers: asMemberOf(viewer, alpha.orgId), payload: {} });
    expect(chat.statusCode).toBe(403);
    // Members can chat but cannot create API keys or change settings.
    const conv = await t.app.inject({ method: 'POST', url: '/v1/conversations', headers: asMemberOf(member, alpha.orgId), payload: {} });
    expect(conv.statusCode).toBe(200);
    const key = await t.app.inject({ method: 'POST', url: '/v1/api-keys', headers: asMemberOf(member, alpha.orgId), payload: { name: 'x', scopes: ['chat'] } });
    expect(key.statusCode).toBe(403);
    const settings = await t.app.inject({ method: 'PATCH', url: '/v1/organizations/current', headers: asMemberOf(member, alpha.orgId), payload: { allowExternalProviders: true } });
    expect(settings.statusCode).toBe(403);
  });

  it('prevents admins from granting ownership', async () => {
    const admin = await register(t.app, 'org-admin');
    const target = await register(t.app, 'target');
    await addMember(t.deps, alpha.orgId, admin.userId, 'ADMIN');
    await addMember(t.deps, alpha.orgId, target.userId, 'MEMBER');
    const row = await t.deps.db.organizationMember.findFirstOrThrow({ where: { organizationId: alpha.orgId, userId: target.userId } });

    const escalate = await t.app.inject({ method: 'PATCH', url: `/v1/members/${row.id}`, headers: asMemberOf(admin, alpha.orgId), payload: { role: 'OWNER' } });
    expect(escalate.statusCode).toBe(403);
    const promote = await t.app.inject({ method: 'PATCH', url: `/v1/members/${row.id}`, headers: asMemberOf(admin, alpha.orgId), payload: { role: 'DEVELOPER' } });
    expect(promote.statusCode).toBe(200);
    expect(promote.json().role).toBe('DEVELOPER');
  });
});

describe('API keys', () => {
  it('authenticate as the organization, limited to their scopes, until revoked', async () => {
    const created = await t.app.inject({ method: 'POST', url: '/v1/api-keys', headers: alpha.headers, payload: { name: 'ci', scopes: ['models:read'] } });
    expect(created.statusCode).toBe(200);
    const { secret, apiKey } = created.json();
    expect(secret).toMatch(/^xyai_sk_/);
    expect(apiKey).not.toHaveProperty('secret');

    const stored = await t.deps.db.apiKey.findUniqueOrThrow({ where: { id: apiKey.id } });
    expect(JSON.stringify(stored)).not.toContain(secret);

    const auth = { authorization: `Bearer ${secret}` };
    expect((await t.app.inject({ method: 'GET', url: '/v1/models', headers: auth })).statusCode).toBe(200);
    // Out of scope (models:read does not include chat) and dashboard-only routes are refused.
    const chat = await t.app.inject({ method: 'POST', url: '/v1/chat/completions', headers: auth, payload: { model: 'x', messages: [{ role: 'user', content: 'hi' }] } });
    expect(chat.statusCode).toBe(403);
    expect((await t.app.inject({ method: 'GET', url: '/v1/members', headers: auth })).statusCode).toBe(403);

    expect((await t.app.inject({ method: 'DELETE', url: `/v1/api-keys/${apiKey.id}`, headers: alpha.headers })).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/v1/models', headers: auth })).statusCode).toBe(401);
  });
});
