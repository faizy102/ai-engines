import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app';
import { loadApiEnv } from '../config/env';
import { createDeps, type AppDeps } from '../deps';
import { testUrls } from './test-env';

export interface TestContext {
  app: FastifyInstance;
  deps: AppDeps;
  close(): Promise<void>;
}

/** A real app instance wired to the test database and Redis. */
export async function createTestApp(): Promise<TestContext> {
  const { databaseUrl, redisUrl } = testUrls();
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    ALLOW_SIGNUP: 'true',
    COOKIE_SECURE: 'false',
    BOOTSTRAP_ADMIN_EMAIL: '',
    BOOTSTRAP_ADMIN_PASSWORD: '',
    RATE_LIMIT_AUTH_PER_MINUTE: '10000',
    RATE_LIMIT_API_PER_MINUTE: '10000',
    DATABASE_POOL_MAX: '5',
  });
  const deps = createDeps(loadApiEnv());
  const app = await buildApp(deps, { logger: false });
  await app.ready();
  return {
    app,
    deps,
    async close() {
      await app.close();
      await deps.close();
    },
  };
}

let seq = 0;
export function uniqueEmail(prefix: string): string {
  seq++;
  return `${prefix}-${Date.now().toString(36)}-${seq}@example.com`;
}

export const PASSWORD = 'IntegrationPass123!';

export interface Session {
  userId: string;
  orgId: string;
  token: string;
  /** Raw `xy_rt=...` cookie pair. */
  refreshCookie: string;
  headers: Record<string, string>;
}

export function cookieFrom(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  const rt = list.find((c) => c.startsWith('xy_rt='));
  if (!rt) throw new Error('No refresh cookie set');
  return rt.split(';')[0]!;
}

export async function register(app: FastifyInstance, prefix: string, organizationName = `${prefix} Org`): Promise<Session> {
  const email = uniqueEmail(prefix);
  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/register',
    payload: { name: `${prefix} user`, email, password: PASSWORD, organizationName },
  });
  if (res.statusCode !== 200) throw new Error(`register failed: ${res.statusCode} ${res.body}`);
  const body = res.json();
  return sessionFrom(body, cookieFrom(res));
}

export function sessionFrom(body: { user: { id: string }; activeOrganizationId: string; accessToken: string }, refreshCookie: string): Session {
  return {
    userId: body.user.id,
    orgId: body.activeOrganizationId,
    token: body.accessToken,
    refreshCookie,
    headers: { authorization: `Bearer ${body.accessToken}`, 'x-organization-id': body.activeOrganizationId },
  };
}

/** Adds an existing user to an organization with a role, directly in the database. */
export async function addMember(deps: AppDeps, organizationId: string, userId: string, role: 'OWNER' | 'ADMIN' | 'DEVELOPER' | 'AGENT_MANAGER' | 'MEMBER' | 'VIEWER') {
  await deps.db.organizationMember.create({ data: { organizationId, userId, role } });
}

export function asMemberOf(session: Session, organizationId: string): Record<string, string> {
  return { authorization: `Bearer ${session.token}`, 'x-organization-id': organizationId };
}

// ---------------------------------------------------------------- fake Ollama

export interface FakeOllama {
  baseUrl: string;
  chatRequests: Array<Record<string, unknown>>;
  /** Tokens streamed for each chat; change per test. */
  tokens: string[];
  /** Delay between streamed tokens, ms. */
  delayMs: number;
  close(): Promise<void>;
}

/** A minimal Ollama-compatible server: /api/version, /api/tags, /api/show and streaming /api/chat. */
export async function startFakeOllama(): Promise<FakeOllama> {
  const state: FakeOllama = {
    baseUrl: '',
    chatRequests: [],
    tokens: ['Hello', ' from', ' the', ' fake', ' model'],
    delayMs: 0,
    close: async () => undefined,
  };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (req.url === '/api/version') return json(res, { version: '0.0.0-fake' });
    if (req.url === '/api/tags') {
      return json(res, { models: [{ name: 'fake:1b', model: 'fake:1b', size: 1000, details: { family: 'fake', parameter_size: '1B' } }] });
    }
    if (req.url === '/api/show') return json(res, { capabilities: ['completion'], model_info: { 'fake.context_length': 4096 } });
    if (req.url === '/api/chat') {
      state.chatRequests.push(body);
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      for (const t of state.tokens) {
        if (res.destroyed) return;
        res.write(JSON.stringify({ model: body.model, message: { role: 'assistant', content: t }, done: false }) + '\n');
        if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
      }
      res.end(
        JSON.stringify({
          model: body.model,
          message: { role: 'assistant', content: '' },
          done: true,
          done_reason: 'stop',
          prompt_eval_count: 12,
          eval_count: state.tokens.length,
          eval_duration: 50_000_000,
        }) + '\n',
      );
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  state.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  state.close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  return state;
}

function json(res: http.ServerResponse, value: unknown) {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
}

/** Registers the fake as a platform Ollama provider with one available chat model. */
export async function createPlatformModel(deps: AppDeps, baseUrl: string, alias = `fake-${Date.now().toString(36)}`) {
  const provider = await deps.db.aiProvider.create({
    data: { name: `Fake Ollama ${alias}`, type: 'OLLAMA', baseUrl, isSelfHosted: true, usesHostPool: true, healthStatus: 'HEALTHY' },
  });
  const model = await deps.db.aiModel.create({
    data: {
      providerId: provider.id,
      name: 'fake:1b',
      alias,
      displayName: 'Fake 1B',
      capabilities: ['chat', 'streaming'],
      contextWindow: 4096,
      maxOutputTokens: 256,
    },
  });
  return { provider, model };
}

/** Parses an SSE body into `{ event, data }` records (comments/pings dropped). */
export function parseSse(body: string): Array<{ event: string; data: any }> {
  return body
    .split('\n\n')
    .map((block) => block.split('\n'))
    .filter((lines) => lines.some((l) => l.startsWith('data:')))
    .map((lines) => {
      const event = lines.find((l) => l.startsWith('event:'))?.slice(6).trim() ?? 'message';
      const data = lines
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .join('\n');
      return { event, data: data === '[DONE]' ? data : JSON.parse(data) };
    });
}
