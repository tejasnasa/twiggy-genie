type Bucket = { count: number; resetAt: number };

const globalStore = globalThis as unknown as { __twiggyRateLimit?: Map<string, Bucket> };
const store: Map<string, Bucket> = (globalStore.__twiggyRateLimit ??= new Map());

export type RateLimitResult = { ok: boolean; remaining: number; retryAfterSeconds: number };

/**
 * Tiny in-memory fixed-window rate limiter (per server instance). Good enough
 * to stop accidental loops/abuse; not a distributed guarantee.
 */
export function rateLimit(key: string, limit: number, windowMs: number, nowMs: number = Date.now()): RateLimitResult {
  if (store.size > 5000) {
    for (const [k, v] of store) if (v.resetAt <= nowMs) store.delete(k);
  }
  const cur = store.get(key);
  if (!cur || cur.resetAt <= nowMs) {
    store.set(key, { count: 1, resetAt: nowMs + windowMs });
    return { ok: true, remaining: Math.max(0, limit - 1), retryAfterSeconds: 0 };
  }
  if (cur.count >= limit) {
    return { ok: false, remaining: 0, retryAfterSeconds: Math.max(1, Math.ceil((cur.resetAt - nowMs) / 1000)) };
  }
  cur.count += 1;
  return { ok: true, remaining: Math.max(0, limit - cur.count), retryAfterSeconds: 0 };
}

export function resetRateLimits(): void {
  store.clear();
}
