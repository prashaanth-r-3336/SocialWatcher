'use strict';

// Items per day and source for a chart. Days are UTC calendar days of the publish time; items without a publish time
// are not charted. Pure: the caller supplies the items (newest first is fine, order does not matter here).
const DAY = 86400000;
const RANGES = new Set([7, 30, 90]);

function dayOf(ms) { return new Date(ms).toISOString().slice(0, 10); }

function buildStats(items, { days = 30, now = Date.now() } = {}) {
  if (!RANGES.has(days)) throw new Error('bad_range');
  const today = Date.parse(`${dayOf(now)}T00:00:00.000Z`);
  const start = today - (days - 1) * DAY;
  const list = [];
  const index = new Map();
  for (let t = start; t <= today; t += DAY) { const d = { date: dayOf(t), total: 0, by_source: {} }; index.set(d.date, d); list.push(d); }
  const bySource = {};
  let counted = 0;
  let undated = 0;
  for (const it of items) {
    const ms = it && it.published_at ? Date.parse(it.published_at) : NaN;
    if (Number.isNaN(ms)) { undated += 1; continue; }
    const bucket = index.get(dayOf(ms));
    if (!bucket) continue; // outside the window
    const src = String(it.source || 'unknown');
    bucket.total += 1;
    bucket.by_source[src] = (bucket.by_source[src] || 0) + 1;
    bySource[src] = (bySource[src] || 0) + 1;
    counted += 1;
  }
  return { days: list, by_source: bySource, total: counted, undated, range_days: days, from: list[0].date, to: list[list.length - 1].date };
}

module.exports = { buildStats, RANGES };
