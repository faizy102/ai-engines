import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPlatformModel, createTestApp, parseSse, register, startFakeOllama, type FakeOllama, type Session, type TestContext } from './harness';

let t: TestContext;
let fake: FakeOllama;
let user: Session;
let modelId: string;
let alias: string;

beforeAll(async () => {
  t = await createTestApp();
  fake = await startFakeOllama();
  const { model } = await createPlatformModel(t.deps, fake.baseUrl);
  modelId = model.id;
  alias = model.alias;
  user = await register(t.app, 'chat');
});
afterAll(async () => {
  await t?.close();
  await fake?.close();
});

async function newConversation(): Promise<string> {
  const res = await t.app.inject({ method: 'POST', url: '/v1/conversations', headers: user.headers, payload: { modelId } });
  expect(res.statusCode).toBe(200);
  return res.json().id;
}

describe('streaming chat', () => {
  it('streams a reply over SSE and persists messages, metrics and usage', async () => {
    fake.tokens = ['Hello', ' from', ' the', ' fake', ' model'];
    const id = await newConversation();
    const res = await t.app.inject({ method: 'POST', url: `/v1/conversations/${id}/messages`, headers: user.headers, payload: { content: 'Say hello' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/event-stream/);

    const events = parseSse(res.body);
    expect(events[0]!.event).toBe('meta');
    const deltas = events.filter((e) => e.event === 'delta').map((e) => e.data.content).join('');
    expect(deltas).toBe('Hello from the fake model');
    const done = events.find((e) => e.event === 'done')!.data.message;
    expect(done).toMatchObject({ status: 'COMPLETED', content: 'Hello from the fake model', inputTokens: 12, outputTokens: 5 });

    // The model received the user turn.
    const sent = fake.chatRequests.at(-1)!;
    expect(JSON.stringify(sent.messages)).toContain('Say hello');

    const detail = (await t.app.inject({ method: 'GET', url: `/v1/conversations/${id}`, headers: user.headers })).json();
    expect(detail.messages.map((m: { role: string }) => m.role)).toEqual(['USER', 'ASSISTANT']);

    const usage = await t.deps.db.usageRecord.findMany({ where: { organizationId: user.orgId, idempotencyKey: `msg:${done.id}` } });
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ kind: 'CHAT', status: 'SUCCEEDED', source: 'DASHBOARD', inputTokens: 12, outputTokens: 5 });
  });

  it('refuses a second generation in the same conversation and supports cancellation with partial content', async () => {
    fake.tokens = Array.from({ length: 40 }, (_, i) => `t${i} `);
    fake.delayMs = 50;
    const id = await newConversation();
    const before = fake.chatRequests.length;
    const streaming = t.app.inject({ method: 'POST', url: `/v1/conversations/${id}/messages`, headers: user.headers, payload: { content: 'Count slowly' } });

    // Wait until the model is generating.
    for (let i = 0; i < 100 && fake.chatRequests.length === before; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 200));

    const busy = await t.app.inject({ method: 'POST', url: `/v1/conversations/${id}/messages`, headers: user.headers, payload: { content: 'Me too' } });
    expect(busy.statusCode).toBe(409);
    expect(busy.json().error.code).toBe('GENERATION_IN_PROGRESS');

    const assistant = await t.deps.db.message.findFirstOrThrow({ where: { conversationId: id, role: 'ASSISTANT' } });
    const cancel = await t.app.inject({ method: 'POST', url: `/v1/conversations/${id}/messages/${assistant.id}/cancel`, headers: user.headers, payload: {} });
    expect(cancel.statusCode).toBe(200);

    const res = await streaming;
    const done = parseSse(res.body).find((e) => e.event === 'done')!.data.message;
    expect(done.status).toBe('CANCELLED');
    expect(done.content.length).toBeGreaterThan(0);
    expect(done.content.length).toBeLessThan(fake.tokens.join('').length);
    fake.delayMs = 0;
  });

  it('blocks external-provider models unless the organization allows them', async () => {
    const provider = await t.deps.db.aiProvider.create({
      data: { organizationId: user.orgId, name: 'Hosted', type: 'OPENAI', baseUrl: 'https://api.openai.example', isSelfHosted: false },
    });
    const external = await t.deps.db.aiModel.create({
      data: { providerId: provider.id, organizationId: user.orgId, name: 'gpt-x', alias: 'gpt-x', displayName: 'GPT X', capabilities: ['chat', 'streaming'] },
    });
    const res = await t.app.inject({ method: 'POST', url: '/v1/conversations', headers: user.headers, payload: { modelId: external.id } });
    expect(res.statusCode).toBe(400);
    const listed = (await t.app.inject({ method: 'GET', url: '/v1/ai-models', headers: user.headers })).json().data.find((m: { id: string }) => m.id === external.id);
    expect(listed).toMatchObject({ usable: false });
  });
});

describe('OpenAI-compatible API', () => {
  let key: string;
  beforeAll(async () => {
    const res = await t.app.inject({ method: 'POST', url: '/v1/api-keys', headers: user.headers, payload: { name: 'sdk', scopes: ['chat'] } });
    key = res.json().secret;
  });

  it('serves non-streaming completions and records usage once per Idempotency-Key', async () => {
    fake.tokens = ['O', 'K'];
    const headers = { authorization: `Bearer ${key}`, 'idempotency-key': 'retry-test-0001' };
    const payload = { model: alias, messages: [{ role: 'user', content: 'Say OK' }] };
    for (let i = 0; i < 2; i++) {
      const res = await t.app.inject({ method: 'POST', url: '/v1/chat/completions', headers, payload });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ object: 'chat.completion', model: alias, choices: [{ message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] });
    }
    const rows = await t.deps.db.usageRecord.findMany({ where: { organizationId: user.orgId, idempotencyKey: 'chat:idem:retry-test-0001' } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.source).toBe('API');
  });

  it('streams OpenAI-style chunks ending with [DONE]', async () => {
    fake.tokens = ['Hi', '!'];
    const res = await t.app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: { authorization: `Bearer ${key}` },
      payload: { model: alias, stream: true, messages: [{ role: 'user', content: 'Hi' }] },
    });
    expect(res.statusCode).toBe(200);
    const events = parseSse(res.body);
    expect(events.at(-1)!.data).toBe('[DONE]');
    const text = events
      .filter((e) => e.data !== '[DONE]')
      .map((e) => e.data.choices[0]?.delta?.content ?? '')
      .join('');
    expect(text).toBe('Hi!');
  });

  it('returns an OpenAI-shaped 404 for unknown models', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/v1/chat/completions', headers: { authorization: `Bearer ${key}` }, payload: { model: 'does-not-exist', messages: [{ role: 'user', content: 'x' }] } });
    expect(res.statusCode).toBe(404);
  });
});
