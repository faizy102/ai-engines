import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { InferenceError } from './errors';

/**
 * Distributed, priority-aware inference slot scheduler backed by Redis.
 *
 * CPU inference on a 4-vCPU host is the scarcest resource on the platform. Every inference
 * (interactive chat, API calls, background embeddings, and later MT jobs) must hold a slot in
 * a *pool* before it talks to a provider:
 *
 *  - Self-hosted CPU providers share the `host` pool (HOST_INFERENCE_CONCURRENCY, default 1).
 *  - Other providers get a dedicated pool `provider:<id>` sized by their maxConcurrency.
 *
 * Waiters sit in a sorted set ordered by (priority, enqueue time), so interactive requests
 * overtake background work while order within a priority stays FIFO. Holders are leases with an
 * expiry renewed by a heartbeat: if a process crashes, its slot frees itself. Waiters refresh a
 * "last seen" score while polling; abandoned waiters are purged.
 */

export const PRIORITY = {
  INTERACTIVE: 0,
  API: 1,
  /** Synchronous translation requests: behind chat, ahead of background work. */
  TRANSLATION: 2,
  BACKGROUND: 5,
} as const;

export interface PoolSpec {
  key: string;
  limit: number;
}

export interface AcquireOptions {
  pool: PoolSpec;
  priority: number;
  maxWaitMs: number;
  maxQueueSize: number;
  signal?: AbortSignal;
  /** Called whenever the 1-based queue position changes while waiting. */
  onPosition?: (position: number) => void;
}

export interface Lease {
  readonly id: string;
  readonly pool: PoolSpec;
  readonly waitedMs: number;
  release(): Promise<void>;
}

export interface PoolStats {
  pool: string;
  limit: number;
  active: number;
  waiting: number;
}

export interface SchedulerOptions {
  prefix?: string;
  leaseTtlMs?: number;
  pollIntervalMs?: number;
  /** Waiters not seen for this long are considered abandoned. */
  waiterStaleMs?: number;
}

const ENQUEUE_LUA = `
local waiters, seen = KEYS[1], KEYS[2]
local id, score, now, maxSize, staleMs = ARGV[1], tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4]), tonumber(ARGV[5])
local stale = redis.call('ZRANGEBYSCORE', seen, '-inf', now - staleMs)
for _, s in ipairs(stale) do
  redis.call('ZREM', waiters, s)
  redis.call('ZREM', seen, s)
end
local size = redis.call('ZCARD', waiters)
if size >= maxSize then return -1 end
redis.call('ZADD', waiters, score, id)
redis.call('ZADD', seen, now, id)
return size
`;

const ACQUIRE_LUA = `
local holders, waiters, seen = KEYS[1], KEYS[2], KEYS[3]
local id, now, limit, leaseTtl, staleMs = ARGV[1], tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4]), tonumber(ARGV[5])
redis.call('ZREMRANGEBYSCORE', holders, '-inf', now)
local stale = redis.call('ZRANGEBYSCORE', seen, '-inf', now - staleMs)
for _, s in ipairs(stale) do
  if s ~= id then
    redis.call('ZREM', waiters, s)
    redis.call('ZREM', seen, s)
  end
end
if not redis.call('ZSCORE', waiters, id) then return -2 end
redis.call('ZADD', seen, now, id)
local free = limit - redis.call('ZCARD', holders)
local rank = redis.call('ZRANK', waiters, id)
if free > 0 and rank < free then
  redis.call('ZREM', waiters, id)
  redis.call('ZREM', seen, id)
  redis.call('ZADD', holders, now + leaseTtl, id)
  return -1
end
return rank
`;

const STATS_LUA = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[1]))
return { redis.call('ZCARD', KEYS[1]), redis.call('ZCARD', KEYS[2]) }
`;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

export class InferenceScheduler {
  private readonly prefix: string;
  private readonly leaseTtlMs: number;
  private readonly pollIntervalMs: number;
  private readonly waiterStaleMs: number;

  constructor(
    private readonly redis: Redis,
    options: SchedulerOptions = {},
  ) {
    this.prefix = options.prefix ?? 'xy:sched';
    this.leaseTtlMs = options.leaseTtlMs ?? 30_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 200;
    this.waiterStaleMs = options.waiterStaleMs ?? 15_000;
  }

  private keys(pool: string) {
    return {
      holders: `${this.prefix}:{${pool}}:holders`,
      waiters: `${this.prefix}:{${pool}}:waiters`,
      seen: `${this.prefix}:{${pool}}:seen`,
    };
  }

  async acquire(options: AcquireOptions): Promise<Lease> {
    const { pool, signal } = options;
    const limit = Math.max(1, Math.floor(pool.limit));
    const k = this.keys(pool.key);
    const id = randomUUID();
    const started = Date.now();
    await this.redis.hset(`${this.prefix}:pools`, pool.key, String(limit));

    const enqueue = async () => {
      const now = Date.now();
      const score = options.priority * 1e13 + now;
      const res = (await this.redis.eval(
        ENQUEUE_LUA,
        2,
        k.waiters,
        k.seen,
        id,
        String(score),
        String(now),
        String(options.maxQueueSize),
        String(this.waiterStaleMs),
      )) as number;
      if (res === -1) {
        throw new InferenceError('QUEUE_FULL', 'The inference queue is full. Please try again shortly.', {
          retryable: false,
        });
      }
    };

    await enqueue();
    let lastPosition = -1;
    try {
      for (;;) {
        if (signal?.aborted) throw new InferenceError('CANCELLED', 'Request cancelled while queued');
        const res = (await this.redis.eval(
          ACQUIRE_LUA,
          3,
          k.holders,
          k.waiters,
          k.seen,
          id,
          String(Date.now()),
          String(limit),
          String(this.leaseTtlMs),
          String(this.waiterStaleMs),
        )) as number;
        if (res === -1) return this.createLease(id, pool, Date.now() - started);
        if (res === -2) {
          // Purged as stale (e.g. event-loop stall). Rejoin; we lose our place, which is fair.
          await enqueue();
        } else if (res + 1 !== lastPosition) {
          lastPosition = res + 1;
          options.onPosition?.(lastPosition);
        }
        if (Date.now() - started > options.maxWaitMs) {
          throw new InferenceError('QUEUE_TIMEOUT', 'Timed out waiting for an inference slot. The server is busy.');
        }
        await sleep(this.pollIntervalMs, signal);
      }
    } catch (err) {
      await this.redis
        .multi()
        .zrem(k.waiters, id)
        .zrem(k.seen, id)
        .exec()
        .catch(() => undefined);
      throw err;
    }
  }

  private createLease(id: string, pool: PoolSpec, waitedMs: number): Lease {
    const k = this.keys(pool.key);
    let released = false;
    const heartbeat = setInterval(
      () => {
        this.redis.zadd(k.holders, 'XX', Date.now() + this.leaseTtlMs, id).catch(() => undefined);
      },
      Math.max(1_000, Math.floor(this.leaseTtlMs / 3)),
    );
    heartbeat.unref();
    return {
      id,
      pool,
      waitedMs,
      release: async () => {
        if (released) return;
        released = true;
        clearInterval(heartbeat);
        await this.redis.zrem(k.holders, id).catch(() => undefined);
      },
    };
  }

  async stats(): Promise<PoolStats[]> {
    const pools = await this.redis.hgetall(`${this.prefix}:pools`);
    const out: PoolStats[] = [];
    for (const [pool, limit] of Object.entries(pools)) {
      const k = this.keys(pool);
      const [active, waiting] = (await this.redis.eval(STATS_LUA, 2, k.holders, k.waiters, String(Date.now()))) as [
        number,
        number,
      ];
      out.push({ pool, limit: Number(limit), active, waiting });
    }
    return out.sort((a, b) => a.pool.localeCompare(b.pool));
  }
}
