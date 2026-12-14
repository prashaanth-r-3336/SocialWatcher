'use strict';

// Fixed-window counters in the RateLimit table (bucket, used), so a restart or a second instance sees the same count.
// Used for anything that changes data. The count is read, then written: two requests at the same instant can both pass
// once, which is fine for abuse control (not for a hard billing limit). Each row carries an expiry; purgeRateLimit removes
// expired rows (one tiny row per active user per window).
function createDurableLimiter({ db, now = Date.now }) {
  async function check(key, limit, windowMs, cost = 1) {
    const t = now();
    const slot = Math.floor(t / windowMs);
    const bucket = `${key}:${slot}`;
    const [row] = await db.find('RateLimit', { where: { bucket }, orderBy: [['ROWID', 'ASC']], limit: 1 });
    const used = row ? Number(row.used) || 0 : 0;
    if (used + cost > limit) return { ok: false, retryAfterMs: Math.max((slot + 1) * windowMs - t, 1000) };
    if (row) await db.update('RateLimit', { ROWID: row.ROWID, used: String(used + cost) });
    else await db.insert('RateLimit', { bucket, used: String(cost), expires: new Date((slot + 2) * windowMs).toISOString() });
    return { ok: true };
  }
  return { check };
}

// Deletes counter rows whose window ended more than a window ago. Run from the scheduled job.
async function purgeRateLimit({ db, now = Date.now }) {
  let total = 0;
  const cutoff = new Date(now()).toISOString();
  for (let i = 0; i < 50; i += 1) { // capped: the next run carries on
    const page = await db.find('RateLimit', { where: {}, lt: { expires: cutoff }, columns: ['ROWID'], limit: 100 });
    if (!page.length) return total;
    await db.remove('RateLimit', page.map((r) => String(r.ROWID)));
    total += page.length;
  }
  return total;
}

module.exports = { createDurableLimiter, purgeRateLimit };
