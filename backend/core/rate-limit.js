import { AppError } from './errors.js';

/**
 * Atomic SQLite/D1 sliding-bucket rate limiter.
 */
export class RateLimiter {
  /**
   * @param {import('./db.js').DbAdapter} db
   * @param {{ windowMs?: number, maxRequests?: number }} [opts]
   */
  constructor(db, opts = {}) {
    this.db = db;
    this.windowMs = Number(opts.windowMs) > 0 ? Number(opts.windowMs) : 60_000;
    this.maxRequests = Number(opts.maxRequests) > 0 ? Number(opts.maxRequests) : 120;
  }

  /**
   * Checks and increments the rate limit counter for a specific key + route scope.
   * @param {string} scope
   * @param {string} actorKey
   * @param {number} [customLimit]
   * @param {number} [customWindowMs]
   */
  async consume(scope, actorKey, customLimit = this.maxRequests, customWindowMs = this.windowMs) {
    const now = Date.now();
    const bucketKey = `${scope}:${actorKey}`;

    const existing = await this.db.queryOne(
      'SELECT count, window_start FROM rate_limits WHERE bucket_key = ?',
      [bucketKey],
    );

    if (!existing || now - Number(existing.window_start) >= customWindowMs) {
      await this.db.execute(
        `INSERT INTO rate_limits (bucket_key, count, window_start)
         VALUES (?, 1, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET count = 1, window_start = excluded.window_start`,
        [bucketKey, now],
      );
      return {
        allowed: true,
        remaining: Math.max(0, customLimit - 1),
        resetAt: now + customWindowMs,
      };
    }

    const nextCount = Number(existing.count) + 1;
    if (nextCount > customLimit) {
      const retryAfterSec = Math.max(1, Math.ceil((Number(existing.window_start) + customWindowMs - now) / 1000));
      throw new AppError(429, 'RATE_LIMITED', 'Too many requests. Please wait before trying again.', {
        retryAfterSec,
      });
    }

    await this.db.execute('UPDATE rate_limits SET count = count + 1 WHERE bucket_key = ?', [bucketKey]);
    return {
      allowed: true,
      remaining: Math.max(0, customLimit - nextCount),
      resetAt: Number(existing.window_start) + customWindowMs,
    };
  }
}
