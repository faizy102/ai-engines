import { Redis, type RedisOptions } from 'ioredis';

/**
 * Redis connections. BullMQ workers require maxRetriesPerRequest: null (blocking commands);
 * request-path connections fail fast instead so an outage surfaces as an error, not a hang.
 */
export function createRedis(url: string, purpose: 'default' | 'bullmq' | 'subscriber' = 'default'): Redis {
  const options: RedisOptions = {
    lazyConnect: false,
    enableReadyCheck: true,
    connectionName: `xy-${purpose}`,
    maxRetriesPerRequest: purpose === 'default' ? 2 : null,
    retryStrategy: (times) => Math.min(times * 200, 5_000),
  };
  return new Redis(url, options);
}
