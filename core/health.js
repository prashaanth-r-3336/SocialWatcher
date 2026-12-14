'use strict';

const { limitsFor } = require('./registry');
const { publicError } = require('./errors');

const DONE = new Set(['done', 'partial']);

// One row per source for the admin health view, worked out from the team's recent runs (newest first) and the source's
// own declaration. No secret value is ever read: only whether the keys a source needs are present.
// State: needs_key (cannot run), paused (a throttle that has not ended), failing (newest run of some term failed),
// idle (never run for this team), ok.
function sourceHealth({ sources, env = {}, runs, now = Date.now }) {
  const t = now();
  return sources.list.map((src) => {
    const readiness = src.ready(env);
    const mine = runs.filter((r) => r.source === src.id); // newest first
    const newestPerTerm = new Map();
    for (const r of mine) if (!newestPerTerm.has(r.term)) newestPerTerm.set(r.term, r);
    const latest = [...newestPerTerm.values()];
    const pausedUntil = latest.filter((r) => r.status === 'paused' && r.retry_at && Date.parse(r.retry_at) > t).map((r) => r.retry_at).sort().pop() || null;
    const failed = latest.some((r) => r.status === 'failed');
    const lastErr = mine.find((r) => r.error && r.status !== 'running');
    const lastOk = mine.find((r) => DONE.has(r.status));
    let state = 'ok';
    if (!readiness.ok) state = 'needs_key';
    else if (pausedUntil) state = 'paused';
    else if (failed) state = 'failing';
    else if (!mine.length) state = 'idle';
    const limits = limitsFor(src, env);
    return {
      id: src.id, label: src.label, state,
      key: src.terms.keyRequired ? (readiness.ok ? 'present' : 'missing') : 'not_needed',
      missing: readiness.ok ? [] : (readiness.missing || []).map(String).slice(0, 5),
      limits: { per_minute: limits.perMinute, per_day: limits.perDay == null ? null : limits.perDay },
      last_run_at: mine.length ? (mine[0].finished_at || mine[0].started_at || null) : null,
      last_success_at: lastOk ? (lastOk.finished_at || lastOk.started_at || null) : null,
      last_error: lastErr ? { code: publicError(lastErr.error), at: lastErr.finished_at || lastErr.started_at || null } : null,
      paused_until: pausedUntil,
    };
  });
}

module.exports = { sourceHealth };
