import type { Redis } from 'ioredis';

/**
 * Lightweight circuit breaker per provider, shared across processes through Redis.
 * Only provider-fault errors (unreachable, timeouts, 5xx, bad credentials) count. After
 * `threshold` failures within `windowMs` the provider is skipped for `cooldownMs`, and the
 * router falls back to the next candidate instead of making users wait on a dead endpoint.
 * The worker's periodic health check persists the long-term status in the database.
 */
export interface HealthTrackerOptions {
  threshold?: number;
  windowMs?: number;
  cooldownMs?: number;
  prefix?: string;
}

export class ProviderHealthTracker {
  private readonly threshold: number;
  private readonly windowMs: number;
  private readonly cooldownMs: number;
  private readonly prefix: string;

  constructor(
    private readonly redis: Redis,
    options: HealthTrackerOptions = {},
  ) {
    this.threshold = options.threshold ?? 3;
    this.windowMs = options.windowMs ?? 60_000;
    this.cooldownMs = options.cooldownMs ?? 30_000;
    this.prefix = options.prefix ?? 'xy:health';
  }

  async isTripped(providerId: string): Promise<boolean> {
    return (await this.redis.exists(`${this.prefix}:${providerId}:open`)) === 1;
  }

  async reportFailure(providerId: string): Promise<boolean> {
    const key = `${this.prefix}:${providerId}:fails`;
    const [[, count]] = (await this.redis.multi().incr(key).pexpire(key, this.windowMs).exec()) as [[null, number]];
    if (count >= this.threshold) {
      await this.redis.set(`${this.prefix}:${providerId}:open`, '1', 'PX', this.cooldownMs);
      return true;
    }
    return false;
  }

  async reportSuccess(providerId: string): Promise<void> {
    await this.redis.del(`${this.prefix}:${providerId}:fails`, `${this.prefix}:${providerId}:open`);
  }
}
