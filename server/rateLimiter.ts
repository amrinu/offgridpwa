/**
 * Bounded sliding-window rate limiter.
 *
 * Security & operational guarantees:
 * - Strictly caps active key count (`maxBuckets`) to prevent unbounded memory growth.
 * - Only prunes expired buckets when approaching capacity; NEVER evicts active buckets
 *   (fails closed with 429 if saturated by active attackers).
 */

export interface RateLimitConsumeResult {
  allowed: boolean;
  retryAfterSec: number;
  remaining: number;
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly maxBuckets: number;

  constructor(options: { windowMs?: number; maxBuckets?: number } = {}) {
    this.windowMs = Math.max(1_000, options.windowMs ?? 60_000);
    this.maxBuckets = Math.max(16, options.maxBuckets ?? 16_384);
  }

  public consume(key: string, limit: number, nowMs = Date.now()): RateLimitConsumeResult {
    const safeLimit = Math.max(1, Math.floor(limit));
    const cutoff = nowMs - this.windowMs;
    const existing = this.buckets.get(key);
    const active = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (active.length >= safeLimit) {
      this.buckets.set(key, active);
      const oldest = active[0] ?? nowMs;
      const retryAfterSec = Math.max(1, Math.ceil((this.windowMs - (nowMs - oldest)) / 1000));
      return { allowed: false, retryAfterSec, remaining: 0 };
    }

    if (!existing && this.buckets.size >= this.maxBuckets) {
      this.pruneExpired(cutoff);
      if (this.buckets.size >= this.maxBuckets) {
        return {
          allowed: false,
          retryAfterSec: Math.max(1, Math.ceil(this.windowMs / 1000)),
          remaining: 0,
        };
      }
    }

    active.push(nowMs);
    this.buckets.set(key, active);
    return {
      allowed: true,
      retryAfterSec: 0,
      remaining: Math.max(0, safeLimit - active.length),
    };
  }

  public pruneExpired(cutoffMs = Date.now() - this.windowMs): number {
    let removed = 0;
    for (const [k, hits] of this.buckets) {
      if (hits.every((ts) => ts <= cutoffMs)) {
        this.buckets.delete(k);
        removed += 1;
      }
    }
    return removed;
  }

  public size(): number {
    return this.buckets.size;
  }
}
