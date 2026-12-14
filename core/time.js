'use strict';

const formatters = new Map();

function formatter(zone) {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(zone, f);
  }
  return f;
}

function zonedParts(t, zone = 'UTC') {
  const out = {};
  for (const p of formatter(zone).formatToParts(new Date(t))) if (p.type !== 'literal') out[p.type] = Number(p.value);
  return out;
}

// "2026-12-10" for the calendar day of time t in the given IANA zone
function dayKey(t, zone = 'UTC') {
  const p = zonedParts(t, zone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

// Milliseconds until the next midnight in that zone (off by at most an hour on a clock-change day)
function msUntilNextDay(t, zone = 'UTC') {
  const p = zonedParts(t, zone);
  return Math.max(86400000 - ((p.hour * 60 + p.minute) * 60 + p.second) * 1000, 1000);
}

function validZone(zone) {
  try { formatter(zone); return true; } catch { return false; }
}

module.exports = { zonedParts, dayKey, msUntilNextDay, validZone };
