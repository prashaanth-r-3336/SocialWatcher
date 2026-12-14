'use strict';

const { dayKey, msUntilNextDay } = require('./time');

const MINUTE = 60000;

// In-memory ledger. One call to take() per request sent to a source.
// limits.dayZone says which calendar a source's daily quota follows (YouTube resets at Pacific midnight).
// A Data Store version must keep the same take(sourceId, limits) contract.
function createQuota({ now = Date.now } = {}) {
  const windows = new Map(); // sourceId -> request timestamps in the last minute
  const days = new Map(); // `${sourceId}|${day}` -> used

  function take(sourceId, limits) {
    const t = now();
    const recent = (windows.get(sourceId) || []).filter((x) => t - x < MINUTE);
    if (recent.length >= limits.perMinute) {
      return { ok: false, reason: 'per_minute', retryAfterMs: Math.max(recent[0] + MINUTE - t, 1000) };
    }
    const zone = limits.dayZone || 'UTC';
    const key = `${sourceId}|${dayKey(t, zone)}`;
    const used = days.get(key) || 0;
    if (limits.perDay != null && used >= limits.perDay) {
      return { ok: false, reason: 'per_day', retryAfterMs: msUntilNextDay(t, zone) };
    }
    recent.push(t);
    windows.set(sourceId, recent);
    days.set(key, used + 1);
    return { ok: true };
  }

  return { take };
}

module.exports = { createQuota };
