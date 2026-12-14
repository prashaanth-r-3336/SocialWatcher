'use strict';

const { dayKey, msUntilNextDay } = require('../core/time');

const MINUTE = 60000;

// Same take(sourceId, limits) contract as core/quota.js, but the daily count lives in the SourceQuota table, so a restart
// or a second process (the scheduled job and the web app) sees the same number. The per-minute window stays in memory:
// it only matters for the next 60 seconds. The count is read, then written: two processes taking at the same instant can
// both pass once, so keep perDay a little under the provider's real limit.
function createDurableQuota({ db, now = Date.now }) {
  const windows = new Map();

  async function take(sourceId, limits) {
    const t = now();
    const recent = (windows.get(sourceId) || []).filter((x) => t - x < MINUTE);
    if (recent.length >= limits.perMinute) {
      return { ok: false, reason: 'per_minute', retryAfterMs: Math.max(recent[0] + MINUTE - t, 1000) };
    }
    if (limits.perDay != null) {
      const zone = limits.dayZone || 'UTC';
      const day = dayKey(t, zone);
      // quota_key is unique in the table: two processes creating the same day's row at once cannot both succeed, so the loser
      // re-reads and counts on the winner's row.
      const quotaKey = `${day}:${sourceId}`;
      const read = async () => (await db.find('SourceQuota', { where: { quota_key: quotaKey }, limit: 1 }))[0];
      let row = await read();
      if (!row) {
        try { await db.insert('SourceQuota', { quota_key: quotaKey, day, source: sourceId, used: 1 }); row = null; } catch (e) { row = await read(); if (!row) throw e; }
      }
      if (row) {
        const used = Number(row.used) || 0;
        if (used >= limits.perDay) return { ok: false, reason: 'per_day', retryAfterMs: msUntilNextDay(t, zone) };
        await db.update('SourceQuota', { ROWID: row.ROWID, used: used + 1 });
      }
    }
    recent.push(t);
    windows.set(sourceId, recent);
    return { ok: true };
  }

  return { take };
}

module.exports = { createDurableQuota };
