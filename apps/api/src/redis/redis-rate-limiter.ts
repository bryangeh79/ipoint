import {
  InMemoryRateLimiter,
  type RateLimitPort,
} from '../auth/rate-limit.port.js';
import type { RedisClientProvider } from './redis.client.js';

/**
 * Atomic fixed-window increment with first-write TTL. Semantics match the
 * InMemoryRateLimiter exactly: the counter increments per consume and the
 * bucket resets when the window expires (`EXPIRE` is set only when the key
 * is first created, i.e. count === 1).
 */
const INCREMENT_AND_EXPIRE_SCRIPT = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return current
`;

/**
 * Each bucket is a set of named uses, so that one use can be given back
 * without touching the others. All buckets are checked before any is changed.
 */
const RESERVE_SCRIPT = `
for _, key in ipairs(KEYS) do
  if redis.call('SCARD', key) >= tonumber(ARGV[2]) then
    return 0
  end
end
for _, key in ipairs(KEYS) do
  redis.call('SADD', key, ARGV[1])
  if redis.call('TTL', key) < 0 then
    redis.call('EXPIRE', key, ARGV[3])
  end
end
return 1
`;

export interface RedisRateLimiterOptions {
  /** Key namespace; isolate test runs to avoid cross-suite interference. */
  namespace?: string;
}

/**
 * Distributed rate limiter on the frozen `RateLimitPort` (closes AHS-003 /
 * D-019-C / gap audit F-02).
 *
 * Frozen CONFIGURABLE ceilings (10/IP/300s login, 5/email/300s login, and
 * the other versioned auth limits) are supplied by the caller from
 * ConfigService — this class never hard-codes a limit.
 *
 * Graceful degradation (documented policy): when Redis is unreachable every
 * consume falls back to a per-instance InMemoryRateLimiter — the request
 * still succeeds with the same ceiling applied per instance (limits are
 * never bypassed, only their distributed scope). This is a security control:
 * degrading to per-instance limiting is strictly safer than no limiting, and
 * it never touches any PG correctness path.
 */
export class RedisRateLimiter implements RateLimitPort {
  private readonly namespace: string;
  private readonly memoryLimiter = new InMemoryRateLimiter();

  constructor(
    private readonly clientProvider: RedisClientProvider,
    options: RedisRateLimiterOptions = {},
  ) {
    this.namespace = options.namespace ?? 'ipoint:ratelimit';
  }

  async consume(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<boolean> {
    try {
      const result: unknown = await this.clientProvider
        .getClient()
        .eval(
          INCREMENT_AND_EXPIRE_SCRIPT,
          1,
          `${this.namespace}:${key}`,
          windowSeconds,
        );
      if (typeof result !== 'number') return false;
      return result <= limit;
    } catch {
      // Graceful degradation: per-instance in-memory limiting, same ceiling.
      return this.memoryLimiter.consume(key, limit, windowSeconds);
    }
  }

  async reserve(
    keys: readonly string[],
    id: string,
    limit: number,
    windowSeconds: number,
  ): Promise<boolean> {
    try {
      const result: unknown = await this.clientProvider
        .getClient()
        .eval(
          RESERVE_SCRIPT,
          keys.length,
          ...this.reservationKeys(keys),
          id,
          limit,
          windowSeconds,
        );
      return result === 1;
    } catch {
      // Graceful degradation: per-instance in-memory limiting, same ceiling.
      return this.memoryLimiter.reserve(keys, id, limit, windowSeconds);
    }
  }

  /** A failure leaves the use counted: the limit may only err on the safe side. */
  async release(keys: readonly string[], id: string): Promise<void> {
    await this.memoryLimiter.release(keys, id);
    try {
      const pipeline = this.clientProvider.getClient().multi();
      for (const key of this.reservationKeys(keys)) pipeline.srem(key, id);
      await pipeline.exec();
    } catch {
      // Redis unreachable: the use expires with its window.
    }
  }

  /** Kept apart from the plain counters, which hold another Redis type. */
  private reservationKeys(keys: readonly string[]): string[] {
    return keys.map((key) => `${this.namespace}:reserved:${key}`);
  }

  /**
   * Reset limiter state (test/dev utility — production code never calls it).
   * Clears the in-memory limiter and every Redis key under the namespace.
   */
  async clear(): Promise<void> {
    this.memoryLimiter.clear();
    try {
      const keys = await this.clientProvider
        .getClient()
        .keys(`${this.namespace}:*`);
      if (keys.length > 0) {
        await this.clientProvider.getClient().del(...keys);
      }
    } catch {
      // Redis unreachable: the in-memory limiter is already cleared.
    }
  }
}
