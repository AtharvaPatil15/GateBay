/**
 * A small in-memory limiter for failed sign-ins: 5 failures per key in 15 minutes.
 * It lives in one process, which is enough for one web container; hardening (Stage 5) moves it to the database
 * so it survives restarts and works across instances.
 */
export interface Throttle {
  blocked(key: string): boolean;
  fail(key: string): void;
  clear(key: string): void;
  /** Gives back one counted attempt, used when a reserved attempt turns out to be a success. */
  refund(key: string): void;
}

export class MemoryThrottle implements Throttle {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private readonly limit = 5,
    private readonly windowMs = 15 * 60_000,
    private readonly now: () => number = Date.now,
  ) {}
  blocked(key: string): boolean {
    const h = this.hits.get(key);
    if (!h) return false;
    if (h.resetAt <= this.now()) {
      this.hits.delete(key);
      return false;
    }
    return h.count >= this.limit;
  }
  fail(key: string): void {
    const t = this.now();
    const h = this.hits.get(key);
    if (!h || h.resetAt <= t) this.hits.set(key, { count: 1, resetAt: t + this.windowMs });
    else h.count++;
    if (this.hits.size > 10_000)
      for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
  }
  clear(key: string): void {
    this.hits.delete(key);
  }
  refund(key: string): void {
    const h = this.hits.get(key);
    if (!h) return;
    if (h.count <= 1) this.hits.delete(key);
    else h.count--;
  }
}
