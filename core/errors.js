'use strict';

// Errors carry a short machine code. Messages never include headers, tokens or response bodies.
function httpError(code, detail, status) {
  const e = new Error(detail ? `${code}: ${detail}` : code);
  e.code = code;
  if (status) e.status = status;
  return e;
}

// A source (or the HTTP helper) throws this when the provider says "slow down".
// The runner pauses that source and records when to try again.
function rateLimited(retryAfterMs, detail) {
  const e = httpError('RATE_LIMITED', detail);
  const ms = Number(retryAfterMs);
  e.retryAfterMs = Math.min(Math.max(Number.isFinite(ms) ? ms : 60000, 1000), 86400000); // at most one day
  return e;
}

// What a viewer may see of a stored run error: a short code made only of letters, digits and underscores (for example
// rate_limited or http_500). Anything else (free text, URLs, provider messages) becomes the fixed word "error".
function publicError(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const s = String(raw);
  if (/^not_ready\b/.test(s)) return 'not_ready';
  return /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(s) ? s.toLowerCase() : 'error';
}

module.exports = { httpError, rateLimited, publicError };
