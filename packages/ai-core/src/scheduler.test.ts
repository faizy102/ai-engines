import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InferenceError } from './errors';
import { InferenceGateway } from './gateway';
import { ProviderHealthTracker } from './health';
import { InferenceScheduler, PRIORITY } from './scheduler';
import type { InferenceTarget } from './gateway';
import type { ChatChunk, ProviderAdapter } from './types';

/**
 * These tests use a real Redis (docker compose up -d redis). They are skipped when Redis is
 * not reachable so a fresh clone can still run the pure unit tests.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
try {
  process.loadEnvFile(path.resolve(here, '../../../.env'));
} catch {
  /* no .env: fall back to the environment */
}
const url = process.env.REDIS_URL ?? 'redis://localhost:6379/0';

let redis: Redis;
let available = false;
const prefix = `test:${process.pid}:${Date.now()}`;

beforeAll(async () => {
  redis = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 1000 });
  try {
    await redis.connect();
    await redis.ping();
    available = true;
  } catch {
    available = false;
  }
});

afterAll(async () => {
  if (available) {
    const keys = await redis.keys(`${prefix}*`);
    if (keys.length) await redis.del(...keys);
  }
  redis.disconnect();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('InferenceScheduler (Redis)', () => {
  it('enforces the pool limit and grants in priority order', async (ctx) => {
    if (!available) ctx.skip();
    const s = new InferenceScheduler(redis, { prefix: `${prefix}:a`, pollIntervalMs: 20 });
    const pool = { key: 'host', limit: 1 };
    const common = { pool, maxQueueSize: 10, maxWaitMs: 5_000 };

    const first = await s.acquire({ ...common, priority: PRIORITY.BACKGROUND });
    const order: string[] = [];
    const bg = s.acquire({ ...common, priority: PRIORITY.BACKGROUND }).then((l) => (order.push('background'), l));
    await sleep(50);
    const positions: number[] = [];
    const interactive = s
      .acquire({ ...common, priority: PRIORITY.INTERACTIVE, onPosition: (p) => positions.push(p) })
      .then((l) => (order.push('interactive'), l));
    await sleep(80);

    const stats = await s.stats();
    expect(stats).toEqual([{ pool: 'host', limit: 1, active: 1, waiting: 2 }]);
    expect(positions[0]).toBe(1); // jumped ahead of the earlier background waiter

    await first.release();
    const l2 = await interactive;
    await l2.release();
    const l3 = await bg;
    await l3.release();
    expect(order).toEqual(['interactive', 'background']);
  });

  it('rejects when the queue is full and times out waiters', async (ctx) => {
    if (!available) ctx.skip();
    const s = new InferenceScheduler(redis, { prefix: `${prefix}:b`, pollIntervalMs: 20 });
    const pool = { key: 'host', limit: 1 };
    const held = await s.acquire({ pool, priority: 0, maxQueueSize: 1, maxWaitMs: 1000 });
    const waiting = s.acquire({ pool, priority: 0, maxQueueSize: 1, maxWaitMs: 150 });
    await sleep(30);
    await expect(s.acquire({ pool, priority: 0, maxQueueSize: 1, maxWaitMs: 1000 })).rejects.toMatchObject({
      code: 'QUEUE_FULL',
    });
    await expect(waiting).rejects.toMatchObject({ code: 'QUEUE_TIMEOUT' });
    await held.release();
  });

  it('frees slots whose holder stopped heartbeating (crash recovery)', async (ctx) => {
    if (!available) ctx.skip();
    const s = new InferenceScheduler(redis, { prefix: `${prefix}:c`, pollIntervalMs: 20, leaseTtlMs: 150 });
    const pool = { key: 'host', limit: 1 };
    // Simulate a crashed holder: a lease entry that will never be renewed.
    await redis.zadd(`${prefix}:c:{host}:holders`, Date.now() + 100, 'ghost');
    const lease = await s.acquire({ pool, priority: 0, maxQueueSize: 5, maxWaitMs: 2000 });
    expect(lease.waitedMs).toBeGreaterThanOrEqual(50);
    await lease.release();
  });

  it('removes a cancelled waiter from the queue', async (ctx) => {
    if (!available) ctx.skip();
    const s = new InferenceScheduler(redis, { prefix: `${prefix}:d`, pollIntervalMs: 20 });
    const pool = { key: 'host', limit: 1 };
    const held = await s.acquire({ pool, priority: 0, maxQueueSize: 5, maxWaitMs: 2000 });
    const ac = new AbortController();
    const waiter = s.acquire({ pool, priority: 0, maxQueueSize: 5, maxWaitMs: 2000, signal: ac.signal });
    await sleep(40);
    ac.abort();
    await expect(waiter).rejects.toMatchObject({ code: 'CANCELLED' });
    expect((await s.stats())[0]).toMatchObject({ active: 1, waiting: 0 });
    await held.release();
  });
});

function fakeAdapter(behaviour: 'ok' | 'down' | 'midstream-fail', reply = 'Hello world'): ProviderAdapter {
  return {
    type: 'OLLAMA',
    async *chatStream(): AsyncGenerator<ChatChunk> {
      if (behaviour === 'down') {
        throw new InferenceError('PROVIDER_ERROR', 'unreachable', { retryable: true, providerFault: true });
      }
      for (const word of reply.split(' ')) {
        yield { type: 'delta', content: word + ' ' };
        if (behaviour === 'midstream-fail') {
          throw new InferenceError('PROVIDER_ERROR', 'connection reset', { retryable: true, providerFault: true });
        }
      }
      yield { type: 'usage', inputTokens: 12, outputTokens: 2, generationMs: 100 };
      yield { type: 'finish', reason: 'stop' };
    },
    listModels: async () => [],
    testConnection: async () => ({ ok: true, latencyMs: 1, message: 'ok', version: null }),
  };
}

function target(id: string, adapter: ProviderAdapter): InferenceTarget {
  return {
    modelId: `m-${id}`,
    modelName: `model-${id}`,
    alias: `model-${id}`,
    displayName: `Model ${id}`,
    providerId: `p-${id}`,
    providerName: `Provider ${id}`,
    providerType: 'OLLAMA',
    isSelfHosted: true,
    pool: { key: `pool-${id}`, limit: 1 },
    adapter,
    contextWindow: 4096,
    maxOutputTokens: 512,
    reasoningCapable: false,
    defaults: {},
    pricing: { inputPer1M: 1, outputPer1M: 2 },
  };
}

describe('InferenceGateway', () => {
  const messages = [{ role: 'user' as const, content: 'hi' }];

  it('streams deltas and reports provider usage and cost', async (ctx) => {
    if (!available) ctx.skip();
    const gw = new InferenceGateway(
      new InferenceScheduler(redis, { prefix: `${prefix}:g1`, pollIntervalMs: 10 }),
      new ProviderHealthTracker(redis, { prefix: `${prefix}:h1` }),
      { maxQueueSize: 5, maxQueueWaitMs: 2000 },
    );
    const deltas: string[] = [];
    const res = await gw.generate({
      targets: [target('a', fakeAdapter('ok'))],
      messages,
      priority: 0,
      onEvent: (e) => e.type === 'delta' && deltas.push(e.content),
    });
    expect(deltas.join('')).toBe('Hello world ');
    expect(res).toMatchObject({ content: 'Hello world ', inputTokens: 12, outputTokens: 2, usageReported: true });
    expect(res.tokensPerSecond).toBe(20);
    expect(res.estimatedCostUsd).toBeCloseTo((12 * 1 + 2 * 2) / 1e6);
  });

  it('falls back to the next model when the primary fails before the first token', async (ctx) => {
    if (!available) ctx.skip();
    const gw = new InferenceGateway(
      new InferenceScheduler(redis, { prefix: `${prefix}:g2`, pollIntervalMs: 10 }),
      new ProviderHealthTracker(redis, { prefix: `${prefix}:h2` }),
      { maxQueueSize: 5, maxQueueWaitMs: 2000 },
    );
    const events: string[] = [];
    const res = await gw.generate({
      targets: [target('a', fakeAdapter('down')), target('b', fakeAdapter('ok', 'from b'))],
      messages,
      priority: 0,
      onEvent: (e) => events.push(e.type),
    });
    expect(res.target.modelId).toBe('m-b');
    expect(res.content).toBe('from b ');
    expect(events).toContain('fallback');
  });

  it('does not fall back after output has started, and keeps the partial text', async (ctx) => {
    if (!available) ctx.skip();
    const gw = new InferenceGateway(
      new InferenceScheduler(redis, { prefix: `${prefix}:g3`, pollIntervalMs: 10 }),
      new ProviderHealthTracker(redis, { prefix: `${prefix}:h3` }),
      { maxQueueSize: 5, maxQueueWaitMs: 2000 },
    );
    await expect(
      gw.generate({
        targets: [target('a', fakeAdapter('midstream-fail')), target('b', fakeAdapter('ok'))],
        messages,
        priority: 0,
      }),
    ).rejects.toMatchObject({ name: 'GenerationFailure', partialContent: 'Hello ' });
  });

  it('returns partial content marked cancelled when the caller aborts mid-stream', async (ctx) => {
    if (!available) ctx.skip();
    const gw = new InferenceGateway(
      new InferenceScheduler(redis, { prefix: `${prefix}:g4`, pollIntervalMs: 10 }),
      new ProviderHealthTracker(redis, { prefix: `${prefix}:h4` }),
      { maxQueueSize: 5, maxQueueWaitMs: 2000 },
    );
    const ac = new AbortController();
    const slow: ProviderAdapter = {
      ...fakeAdapter('ok'),
      async *chatStream({ signal }) {
        yield { type: 'delta', content: 'partial' };
        await new Promise((_, reject) =>
          signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
        );
      },
    };
    const promise = gw.generate({
      targets: [target('a', slow)],
      messages,
      priority: 0,
      signal: ac.signal,
      onEvent: (e) => e.type === 'delta' && ac.abort(),
    });
    const res = await promise;
    expect(res).toMatchObject({ cancelled: true, content: 'partial', finishReason: 'cancelled' });
  });
});
