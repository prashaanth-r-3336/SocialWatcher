'use strict';

const { httpError, rateLimited } = require('./errors');
const { msUntilNextDay } = require('./time');

async function readCapped(res, maxBytes, signal) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const t = await res.text();
    if (t.length > maxBytes) throw httpError('response_too_large');
    return t;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw httpError('response_too_large');
      }
      chunks.push(value);
    }
  } catch (e) {
    if (e && e.code) throw e;
    if (signal.aborted) throw httpError('timeout');
    throw httpError('network_error', e && e.name);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// A fetch that sources are allowed to use. Read-only (GET), HTTPS only, declared hosts only,
// no redirects, a timeout and a response size cap.
function makeFetch({ hosts, timeoutMs = 10000, maxBytes = 2000000, fetchImpl } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  const allowed = new Set((hosts || []).map((h) => String(h).toLowerCase()));
  return async function guardedFetch(url, opts = {}) {
    let u;
    try { u = new URL(url); } catch { throw httpError('bad_url'); }
    if (u.protocol !== 'https:') throw httpError('https_only');
    if (u.username || u.password) throw httpError('credentials_in_url');
    if (!allowed.has(u.hostname.toLowerCase())) throw httpError('host_not_allowed', u.hostname);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      let res;
      try {
        res = await doFetch(u.href, { method: 'GET', headers: opts.headers || {}, redirect: 'manual', signal: ctrl.signal });
      } catch (e) {
        if (ctrl.signal.aborted) throw httpError('timeout');
        throw httpError('network_error', e && e.name);
      }
      if (res.status >= 300 && res.status < 400) throw httpError('redirect_refused', String(res.status), res.status);
      const len = Number(res.headers.get('content-length'));
      if (Number.isFinite(len) && len > maxBytes) throw httpError('response_too_large');
      const text = await readCapped(res, maxBytes, ctrl.signal);
      return {
        status: res.status,
        ok: res.status >= 200 && res.status < 300,
        headers: res.headers,
        text,
        json() {
          try { return JSON.parse(text); } catch { throw httpError('bad_json'); }
        },
      };
    } finally {
      clearTimeout(timer);
    }
  };
}

function retryAfterMs(headers, nowMs) {
  const ra = headers.get('retry-after');
  if (ra) {
    const secs = Number(ra);
    if (Number.isFinite(secs)) return secs * 1000;
    const when = Date.parse(ra);
    if (!Number.isNaN(when)) return Math.max(when - nowMs, 1000);
  }
  const reset = Number(headers.get('x-ratelimit-reset'));
  if (Number.isFinite(reset) && reset > 0) return Math.max(reset * 1000 - nowMs, 1000);
  return 60000;
}

const GOOGLE_DAILY = new Set(['quotaExceeded', 'dailyLimitExceeded']);
const GOOGLE_RATE = new Set(['rateLimitExceeded', 'userRateLimitExceeded']);

// Google APIs answer a spent quota with 403 and a reason in the JSON body.
// Daily quotas reset at midnight Pacific time.
function googleQuota(res, nowMs) {
  if (res.status !== 403) return null;
  try {
    const e = JSON.parse(res.text).error || {};
    const reasons = [...(Array.isArray(e.errors) ? e.errors : []), ...(Array.isArray(e.details) ? e.details : [])].map((x) => x && x.reason);
    if (reasons.some((r) => GOOGLE_DAILY.has(r))) return msUntilNextDay(nowMs, 'America/Los_Angeles');
    if (reasons.some((r) => GOOGLE_RATE.has(r))) return 60000;
  } catch { /* not a Google error body */ }
  return null;
}

// GET a URL and parse JSON. Turns "slow down" answers into RATE_LIMITED and other failures into http_<status>.
function makeGetJson(guardedFetch, now = Date.now) {
  return async function getJson(url, headers = {}) {
    const res = await guardedFetch(url, { headers });
    if (res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) {
      throw rateLimited(retryAfterMs(res.headers, now()), `http_${res.status}`);
    }
    const waitMs = googleQuota(res, now());
    if (waitMs != null) throw rateLimited(waitMs, 'quota_exceeded');
    if (!res.ok) throw httpError(`http_${res.status}`, '', res.status);
    return res.json();
  };
}

module.exports = { makeFetch, makeGetJson };
