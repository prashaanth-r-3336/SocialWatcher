'use strict';

// Fixed-window counters kept in memory. Same check(key, limit, windowMs, cost) contract as the durable limiter, so the
// router does not care which one it holds. Used for the per-address guard and for reads, where a restart losing the count
// only means a fresh window.
function createMemoryLimiter({ now = Date.now, maxKeys = 5000 } = {}) {
  const windows = new Map();
  function prune(t) {
    for (const [k, w] of windows) if (w.end <= t) windows.delete(k);
    // Still too many live keys (a flood of distinct addresses): drop the oldest rather than grow without limit.
    while (windows.size > maxKeys) windows.delete(windows.keys().next().value);
  }
  async function check(key, limit, windowMs, cost = 1) {
    const t = now();
    let w = windows.get(key);
    if (!w || w.end <= t) {
      if (windows.size >= maxKeys) prune(t);
      w = { end: t + windowMs, used: 0 };
      windows.set(key, w);
    }
    if (w.used + cost > limit) return { ok: false, retryAfterMs: Math.max(w.end - t, 1000) };
    w.used += cost;
    return { ok: true };
  }
  return { check };
}

module.exports = { createMemoryLimiter };
