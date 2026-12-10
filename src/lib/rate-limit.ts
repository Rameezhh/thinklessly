type Bucket = { tokens: number; updatedAt: number };

const buckets = new Map<string, Bucket>();

function limitPerMinute(): number {
  const parsed = Number.parseInt(process.env.API_RATE_LIMIT ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 120;
}

/**
 * Process-local token bucket. Enough for a single-machine deployment; the
 * database per-user queue caps remain the durable limit.
 */
export function takeToken(key: string, now = Date.now()): { ok: boolean; retryAfterSeconds: number } {
  const capacity = limitPerMinute();
  const refillPerMs = capacity / 60_000;
  const bucket = buckets.get(key) ?? { tokens: capacity, updatedAt: now };
  const elapsed = Math.max(0, now - bucket.updatedAt);
  bucket.tokens = Math.min(capacity, bucket.tokens + elapsed * refillPerMs);
  bucket.updatedAt = now;

  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    buckets.set(key, bucket);
    return { ok: true, retryAfterSeconds: 0 };
  }

  buckets.set(key, bucket);
  const waitMs = (1 - bucket.tokens) / refillPerMs;
  return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
}

export function maxQueueDepth(): number {
  const parsed = Number.parseInt(process.env.MAX_QUEUE ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 500;
}