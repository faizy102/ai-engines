import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChatChunk, ProviderConfig } from '@xy/ai-core';
import { createProviderAdapter, matchesAllowlist, toAnthropicMessages } from './index';

type Handler = (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void;
const routes = new Map<string, Handler>();
const seenBodies = new Map<string, unknown>();
let server: http.Server;
let base: string;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const key = `${req.method} ${req.url}`;
      if (body) seenBodies.set(key, JSON.parse(body));
      const handler = routes.get(key);
      if (!handler) {
        res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: `no route ${key}` }));
        return;
      }
      handler(req, body, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

const cfg = (type: ProviderConfig['type'], path = '', extra: Partial<ProviderConfig> = {}): ProviderConfig => ({
  type,
  baseUrl: base + path,
  apiKey: 'test-key',
  timeoutMs: 2_000,
  allowPrivateNetwork: true,
  ...extra,
});

async function collect(it: AsyncIterable<ChatChunk>) {
  const out: ChatChunk[] = [];
  for await (const c of it) out.push(c);
  return out;
}

function text(chunks: ChatChunk[], type: 'delta' | 'reasoning' = 'delta') {
  return chunks
    .filter((c) => c.type === type)
    .map((c) => (c as { content: string }).content)
    .join('');
}

describe('Ollama adapter', () => {
  it('streams NDJSON with thinking, content and timing metrics', async () => {
    routes.set('POST /api/chat', (_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write(JSON.stringify({ message: { role: 'assistant', content: '', thinking: 'hmm' }, done: false }) + '\n');
      res.write(JSON.stringify({ message: { role: 'assistant', content: 'Hel' }, done: false }) + '\n');
      res.write(JSON.stringify({ message: { role: 'assistant', content: 'lo' }, done: false }) + '\n');
      res.end(
        JSON.stringify({ done: true, done_reason: 'length', prompt_eval_count: 7, eval_count: 3, eval_duration: 150_000_000 }) +
          '\n',
      );
    });
    const adapter = createProviderAdapter(cfg('OLLAMA'));
    const chunks = await collect(
      adapter.chatStream({
        model: 'qwen3.5:4b',
        messages: [{ role: 'user', content: 'hi' }],
        params: { contextWindow: 8192, maxOutputTokens: 100, reasoning: false, keepAlive: '10m', temperature: 0.2 },
      }),
    );
    expect(text(chunks)).toBe('Hello');
    expect(text(chunks, 'reasoning')).toBe('hmm');
    expect(chunks).toContainEqual({ type: 'usage', inputTokens: 7, outputTokens: 3, generationMs: 150 });
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: 'length' });
    expect(seenBodies.get('POST /api/chat')).toMatchObject({
      model: 'qwen3.5:4b',
      stream: true,
      think: false,
      keep_alive: '10m',
      options: { num_ctx: 8192, num_predict: 100, temperature: 0.2 },
    });
  });

  it('maps a missing model to a retryable MODEL_UNAVAILABLE error', async () => {
    routes.set('POST /api/chat', (_req, _b, res) => {
      res.writeHead(404, { 'content-type': 'application/json' }).end(JSON.stringify({ error: "model 'nope' not found" }));
    });
    const adapter = createProviderAdapter(cfg('OLLAMA'));
    await expect(
      collect(adapter.chatStream({ model: 'nope', messages: [{ role: 'user', content: 'x' }], params: {} })),
    ).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE', retryable: true });
  });

  it('times out when the server stalls mid-stream', async () => {
    routes.set('POST /api/chat', (_req, _b, res) => {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write(JSON.stringify({ message: { content: 'a' }, done: false }) + '\n');
      // never ends
    });
    const adapter = createProviderAdapter(cfg('OLLAMA', '', { timeoutMs: 200 }));
    await expect(
      collect(adapter.chatStream({ model: 'm', messages: [{ role: 'user', content: 'x' }], params: {} })),
    ).rejects.toMatchObject({ code: 'PROVIDER_TIMEOUT', providerFault: true });
  });

  it('discovers models with capabilities and native context length', async () => {
    routes.set('GET /api/tags', (_r, _b, res) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          models: [
            { name: 'qwen3.5:4b', model: 'qwen3.5:4b', size: 3_400_000_000, details: { family: 'qwen35', parameter_size: '4B', quantization_level: 'Q4_K_M' } },
          ],
        }),
      );
    });
    routes.set('POST /api/show', (_r, _b, res) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({ capabilities: ['completion', 'tools', 'thinking', 'vision'], model_info: { 'qwen35.context_length': 262144 } }),
      );
    });
    const models = await createProviderAdapter(cfg('OLLAMA')).listModels();
    expect(models[0]).toMatchObject({
      name: 'qwen3.5:4b',
      sizeBytes: 3_400_000_000,
      details: { nativeContextLength: 262144, quantization: 'Q4_K_M' },
    });
    expect(models[0]!.capabilities).toEqual(
      expect.arrayContaining(['chat', 'streaming', 'tools', 'reasoning', 'vision', 'structured_output']),
    );
  });

  it('creates embeddings', async () => {
    routes.set('POST /api/embed', (_r, _b, res) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ embeddings: [[0.1, 0.2]], prompt_eval_count: 4 }));
    });
    const out = await createProviderAdapter(cfg('OLLAMA')).embed!({ model: 'e', input: ['hello'] });
    expect(out).toEqual({ vectors: [[0.1, 0.2]], inputTokens: 4 });
  });
});

describe('OpenAI-compatible adapter', () => {
  const sse = (res: http.ServerResponse, frames: unknown[]) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const f of frames) res.write(`data: ${JSON.stringify(f)}\n\n`);
    res.end('data: [DONE]\n\n');
  };

  it('streams deltas, reasoning and the trailing usage chunk', async () => {
    routes.set('POST /v1/chat/completions', (_r, _b, res) =>
      sse(res, [
        { choices: [{ delta: { reasoning_content: 'think' } }] },
        { choices: [{ delta: { content: 'Hi' } }] },
        { choices: [{ delta: { content: ' there' }, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 9, completion_tokens: 2 } },
      ]),
    );
    const adapter = createProviderAdapter(cfg('DEEPSEEK', '/v1'));
    const chunks = await collect(
      adapter.chatStream({ model: 'deepseek-chat', messages: [{ role: 'user', content: 'x' }], params: { maxOutputTokens: 50 } }),
    );
    expect(text(chunks)).toBe('Hi there');
    expect(text(chunks, 'reasoning')).toBe('think');
    expect(chunks).toContainEqual({ type: 'usage', inputTokens: 9, outputTokens: 2 });
    expect(seenBodies.get('POST /v1/chat/completions')).toMatchObject({
      max_tokens: 50,
      stream_options: { include_usage: true },
    });
  });

  it('uses max_completion_tokens for OpenAI and a bearer token', async () => {
    let auth = '';
    routes.set('POST /v1/chat/completions', (req, _b, res) => {
      auth = req.headers.authorization ?? '';
      sse(res, [{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }]);
    });
    await collect(
      createProviderAdapter(cfg('OPENAI', '/v1')).chatStream({ model: 'gpt', messages: [{ role: 'user', content: 'x' }], params: { maxOutputTokens: 10 } }),
    );
    expect(auth).toBe('Bearer test-key');
    expect(seenBodies.get('POST /v1/chat/completions')).toMatchObject({ max_completion_tokens: 10 });
  });

  it('flags rejected credentials as a provider fault', async () => {
    routes.set('POST /v1/chat/completions', (_r, _b, res) => {
      res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'bad key' } }));
    });
    await expect(
      collect(createProviderAdapter(cfg('OPENAI', '/v1')).chatStream({ model: 'gpt', messages: [{ role: 'user', content: 'x' }], params: {} })),
    ).rejects.toMatchObject({ code: 'PROVIDER_ERROR', providerFault: true, retryable: true });
  });

  it('refuses private-network URLs for tenant providers (SSRF)', async () => {
    const adapter = createProviderAdapter(cfg('OPENAI_COMPATIBLE', '/v1', { allowPrivateNetwork: false }));
    await expect(adapter.listModels()).rejects.toMatchObject({ code: 'PROVIDER_ERROR' });
  });
});

describe('Anthropic adapter', () => {
  it('parses Messages API events', async () => {
    routes.set('POST /v1/messages', (req, _b, res) => {
      expect(req.headers['x-api-key']).toBe('test-key');
      expect(req.headers['anthropic-version']).toBe('2023-06-01');
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      ev('message_start', { message: { usage: { input_tokens: 11, output_tokens: 1 } } });
      ev('content_block_delta', { delta: { type: 'text_delta', text: 'Bonjour' } });
      ev('message_delta', { delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 5 } });
      ev('message_stop', {});
      res.end();
    });
    const chunks = await collect(
      createProviderAdapter(cfg('ANTHROPIC')).chatStream({
        model: 'claude',
        messages: [
          { role: 'system', content: 'be brief' },
          { role: 'user', content: 'hi' },
        ],
        params: { maxOutputTokens: 5 },
      }),
    );
    expect(text(chunks)).toBe('Bonjour');
    expect(chunks).toContainEqual({ type: 'usage', inputTokens: 11, outputTokens: 5 });
    expect(chunks.at(-1)).toEqual({ type: 'finish', reason: 'length' });
    expect(seenBodies.get('POST /v1/messages')).toMatchObject({ system: 'be brief', max_tokens: 5 });
  });

  it('merges consecutive same-role turns and never starts with assistant', () => {
    const out = toAnthropicMessages([
      { role: 'assistant', content: 'a' },
      { role: 'user', content: 'b' },
      { role: 'user', content: 'c' },
    ]);
    expect(out.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(out.messages[2]!.content).toBe('b\n\nc');
  });
});

describe('Gemini adapter', () => {
  it('separates thought parts from answer parts', async () => {
    routes.set('POST /v1beta/models/gemini-x:streamGenerateContent?alt=sse', (_r, _b, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'plan', thought: true }] } }] })}\n\n`);
      res.write(
        `data: ${JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Answer' }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 6, candidatesTokenCount: 1, thoughtsTokenCount: 2 },
        })}\n\n`,
      );
      res.end();
    });
    const chunks = await collect(
      createProviderAdapter(cfg('GEMINI', '/v1beta')).chatStream({
        model: 'models/gemini-x',
        messages: [{ role: 'user', content: 'q' }],
        params: { reasoning: true },
      }),
    );
    expect(text(chunks)).toBe('Answer');
    expect(text(chunks, 'reasoning')).toBe('plan');
    expect(chunks).toContainEqual({ type: 'usage', inputTokens: 6, outputTokens: 3 });
  });
});

describe('Ollama pull allowlist', () => {
  it('matches glob patterns', () => {
    const allow = ['qwen3.5:*', 'qwen3-embedding:*'];
    expect(matchesAllowlist('qwen3.5:4b', allow)).toBe(true);
    expect(matchesAllowlist('qwen3-embedding:0.6b', allow)).toBe(true);
    expect(matchesAllowlist('llama3:70b', allow)).toBe(false);
    expect(matchesAllowlist('qwen3.5x:4b', allow)).toBe(false);
  });
});
