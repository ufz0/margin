/**
 * Small in-memory failure limiter for authentication routes.
 *
 * Keys are pruned on write and the map is capped, so an attacker cannot grow
 * memory without bound by cycling usernames.
 */
export function createFailureLimiter({ limit, windowMs, maxKeys = 10_000 }) {
  const buckets = new Map();

  function prune(now) {
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
    while (buckets.size > maxKeys) {
      buckets.delete(buckets.keys().next().value);
    }
  }

  return {
    isBlocked(key) {
      const bucket = buckets.get(key);
      if (!bucket) return false;
      if (bucket.resetAt <= Date.now()) {
        buckets.delete(key);
        return false;
      }
      return bucket.count >= limit;
    },

    recordFailure(key) {
      const now = Date.now();
      let bucket = buckets.get(key);
      if (!bucket || bucket.resetAt <= now) {
        bucket = { count: 0, resetAt: now + windowMs };
        buckets.set(key, bucket);
      }
      bucket.count += 1;
      if (buckets.size > maxKeys) prune(now);
    },

    clear(key) {
      buckets.delete(key);
    },
  };
}
