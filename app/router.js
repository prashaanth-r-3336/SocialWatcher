'use strict';

// HTTP handler for the app. Pure: identity, storage and sources come in as arguments, so it runs the same in tests and on AppSail.
const fs = require('node:fs');
const path = require('node:path');
const { runScan } = require('../core/runner');
const { limitsFor } = require('../core/registry');
const { createQuota } = require('../core/quota');
const { publicError } = require('../core/errors');
const { sourceHealth } = require('../core/health');
const { createMemoryLimiter } = require('../core/ratelimit');
const { userKeyOf, cleanEmail, labelOf, ROLES, ID } = require('../store/brand');

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const SCAN_COOLDOWN_MS = 60000;
const MAX_MEMBERS = 50;
// Limits. Per address is a cheap guard before anything else runs; per user is the fair-use limit once signed in.
// Reads are counted in memory; anything that changes data is counted in the database (writeLimiter), so it survives restarts.
const LIMITS = { ipPerMinute: 300, readPerMinute: 120, searchCost: 5, writePerHour: 100 };

function createApp({ identify, openStore, sources, env = {}, zaid = null, now = Date.now, webDir = path.join(__dirname, 'web'), log = () => {}, fetchImpl, openWriteLimiter = null, limits = LIMITS }) {
  // Static files are read once and served from a fixed list: no path from the request ever reaches the disk.
  const files = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/index.html', ['index.html', 'text/html; charset=utf-8']], // where Catalyst's hosted sign-in sends people back to
    ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
    ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ]);
  const staticBody = new Map();
  for (const [route, [file, type]] of files) staticBody.set(route, { type, body: fs.readFileSync(path.join(webDir, file)) });

  const quota = createQuota({ now });
  const memLimiter = createMemoryLimiter({ now }); // per user (reads and the fallback write counter)
  const ipLimiter = createMemoryLimiter({ now }); // per address, unsigned requests only: its own map so a flood of addresses cannot push users out
  const scanning = new Set();
  const lastScan = new Map();

  const send = (res, status, body, extra = {}) => {
    const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
    const payload = isJson ? JSON.stringify(body) : body;
    res.writeHead(status, {
      'Content-Type': isJson ? 'application/json; charset=utf-8' : extra.type,
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Cache-Control': 'no-store',
    });
    res.end(payload);
  };
  const fail = (res, status, code) => send(res, status, { error: code });
  const tooMany = (res, retryAfterMs) => {
    const secs = Math.max(1, Math.ceil(retryAfterMs / 1000));
    res.setHeader('Retry-After', String(secs)); // headers set here are kept by writeHead below
    return send(res, 429, { error: 'rate_limited', retry_after: secs });
  };
  // The nearest proxy appends the caller's address last; earlier entries can be written by the caller, so only the last counts.
  // Behind Catalyst's front end every client showed the same forwarded address when tested (2026-12-10), so this key may be
  // shared by all unsigned callers. That is why only unsigned requests are counted by address (see the check in handle).
  const addressOf = (req) => {
    const fwd = String(req.headers['x-zc-forwarded-for'] || req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean);
    return fwd.length ? fwd[fwd.length - 1].slice(0, 64) : (req.socket && req.socket.remoteAddress) || 'unknown';
  };

  const publicSource = (s) => ({
    id: s.id, label: s.label, ready: Boolean(s.ready(env).ok),
    terms: { termsUrl: s.terms.termsUrl, attribution: s.terms.attribution || null, retentionDays: s.terms.retentionDays || null, derivedMetricsAllowed: s.terms.derivedMetricsAllowed !== false, checkedOn: s.terms.checkedOn || null },
  });
  const int = (v, def, min, max) => {
    if (v === null || v === undefined || v === '') return def;
    const n = Number(v);
    return Number.isInteger(n) && n >= min && n <= max ? n : NaN;
  };

  // Checks for any request that changes data. Our own page adds the header; another site cannot add it without a
  // cross-origin preflight, which we never allow. Browsers also say how the request relates to our site (Sec-Fetch-Site)
  // and pages cannot forge it. Host is not used when that is present: behind Catalyst's proxy it is not the public address.
  const csrfProblem = (req) => {
    if (req.headers['x-requested-with'] !== 'socialwatcher') return 'csrf_header';
    const site = req.headers['sec-fetch-site'];
    if (site) return site === 'same-origin' ? null : 'csrf_origin';
    if (req.headers.origin) {
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      let originHost = null;
      try { originHost = new URL(req.headers.origin).host; } catch { originHost = null; }
      if (!host || originHost !== host) return 'csrf_origin';
    }
    return null;
  };
  const readJson = (req, max = 2048) => new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > max) { reject(new Error('body_too_large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); resolve(v && typeof v === 'object' && !Array.isArray(v) ? v : {}); } catch { reject(new Error('bad_json')); } });
    req.on('error', reject);
  });

  return async function handle(req, res) {
    try {
      const url = new URL(req.url, 'http://local');
      const p = url.pathname;
      const method = req.method;

      if (p === '/health') return method === 'GET' ? send(res, 200, { status: 'ok' }) : fail(res, 405, 'method_not_allowed');
      if (staticBody.has(p)) {
        if (method !== 'GET') return fail(res, 405, 'method_not_allowed');
        const f = staticBody.get(p);
        return send(res, 200, f.body, { type: f.type });
      }
      if (!p.startsWith('/api/')) return fail(res, 404, 'not_found');

      // Everything under /api needs a verified user who belongs to a tenant. Default is deny.
      let who = null;
      try { who = await identify(req); } catch { who = null; } // no usable Catalyst session means not signed in
      if (!who || !who.email) {
        // Only people who are not signed in are counted by address, so a flood of unsigned requests can never lock out members.
        const ip = await ipLimiter.check(`ip:${addressOf(req)}`, limits.ipPerMinute, 60000);
        return ip.ok ? fail(res, 401, 'sign_in_required') : tooMany(res, ip.retryAfterMs);
      }
      let userKey;
      try { userKey = userKeyOf(who.email); } catch { return fail(res, 401, 'sign_in_required'); }
      // Counted before any storage work. A text search reads several pages from the database, so it costs more.
      const cost = p.endsWith('/items') && url.searchParams.get('q') ? limits.searchCost : 1;
      const read = await memLimiter.check(`u:${userKey}`, limits.readPerMinute, 60000, cost);
      if (!read.ok) return tooMany(res, read.retryAfterMs);
      if (method !== 'GET') {
        let w;
        try { w = await (openWriteLimiter ? openWriteLimiter(req) : memLimiter).check(`w:${userKey}`, limits.writePerHour, 3600000); } catch { return fail(res, 500, 'server_error'); } // cannot count: refuse
        if (!w.ok) return tooMany(res, w.retryAfterMs);
      }
      const store = await openStore(req);
      const memberships = await store.listMembershipsForUser(userKey);
      if (!memberships.length) return fail(res, 403, 'no_access');
      const wanted = url.searchParams.get('tenant');
      const member = wanted ? memberships.find((m) => m.tenant_id === wanted) : memberships[0];
      if (!member) return fail(res, 403, 'no_access');
      const tenantId = member.tenant_id;
      const isAdmin = member.role === 'admin';
      let actorLabel = '';
      try { actorLabel = labelOf(who.email); } catch { actorLabel = ''; }
      // Written BEFORE the action: if the record cannot be saved, the action does not happen.
      const audit = (action, target = '', detail = '') => store.addAudit(tenantId, { action, actor_key: userKey, actor_label: actorLabel, target, detail });

      if (p === '/api/me' && method === 'GET') {
        const t = await store.getTenant(tenantId);
        return send(res, 200, { tenant: { id: tenantId, name: t ? t.name : tenantId }, role: member.role, tenants: memberships.map((m) => m.tenant_id), signout_zaid: zaid });
      }
      if (p === '/api/sources' && method === 'GET') return send(res, 200, { sources: sources.list.map(publicSource) });
      if (p === '/api/brands' && method === 'GET') {
        const brands = await store.listBrands(tenantId);
        return send(res, 200, { brands: brands.map((b) => ({ brand_id: b.brand_id, name: b.name, terms: b.terms, enabled_sources: b.enabled_sources, status: b.status })) });
      }

      if (p === '/api/health/sources') {
        if (!isAdmin) return fail(res, 403, 'admin_only');
        if (method !== 'GET') return fail(res, 405, 'method_not_allowed');
        return send(res, 200, { sources: sourceHealth({ sources, env, runs: await store.listRecentRuns(tenantId, { limit: 200 }), now }) });
      }
      if (p === '/api/audit') {
        if (!isAdmin) return fail(res, 403, 'admin_only');
        if (method !== 'GET') return fail(res, 405, 'method_not_allowed');
        return send(res, 200, { entries: await store.listAudit(tenantId, { limit: 50 }) });
      }
      if (p === '/api/members' || p.startsWith('/api/members/')) {
        if (!isAdmin) return fail(res, 403, 'admin_only');
        const list = await store.listMembers(tenantId);
        if (p === '/api/members' && method === 'GET') {
          return send(res, 200, { members: list.map((x) => ({ id: x.user_key, label: x.label || '(no label)', role: x.role, you: x.user_key === userKey })) });
        }
        if (method !== 'POST' && method !== 'DELETE') return fail(res, 405, 'method_not_allowed');
        const csrf = csrfProblem(req);
        if (csrf) return fail(res, 403, csrf);
        const admins = list.filter((x) => x.role === 'admin');
        if (p === '/api/members' && method === 'POST') {
          // Adds a person, or changes their role. They then sign in with Zoho: access follows the verified email.
          let body;
          try { body = await readJson(req); } catch (e) { return fail(res, e.message === 'body_too_large' ? 413 : 400, e.message === 'body_too_large' ? 'too_large' : 'bad_json'); }
          let email; let key; let label;
          try { email = cleanEmail(body.email); key = userKeyOf(email); label = labelOf(email); } catch { return fail(res, 400, 'bad_email'); }
          if (!ROLES.has(body.role)) return fail(res, 400, 'bad_role');
          const existing = list.find((x) => x.user_key === key);
          if (!existing && list.length >= MAX_MEMBERS) return fail(res, 409, 'member_limit');
          if (key === userKey) return fail(res, 400, 'not_yourself');
          if (existing && existing.role === 'admin' && body.role !== 'admin' && admins.length <= 1) return fail(res, 409, 'last_admin');
          await audit(existing ? 'member_changed' : 'member_added', label, existing ? `${existing.role} to ${body.role}` : body.role);
          await store.putMembership(tenantId, key, body.role, label);
          return send(res, 200, { id: key, label, role: body.role });
        }
        const del = p.match(/^\/api\/members\/([a-f0-9]{64})$/);
        if (del && method === 'DELETE') {
          const key = del[1];
          if (key === userKey) return fail(res, 400, 'not_yourself');
          const target = list.find((x) => x.user_key === key); // only members of THIS tenant can be found
          if (!target) return fail(res, 404, 'not_found');
          if (target.role === 'admin' && admins.length <= 1) return fail(res, 409, 'last_admin');
          await audit('member_removed', target.label || '', target.role);
          await store.removeMembership(tenantId, key);
          return send(res, 200, { removed: true });
        }
        return fail(res, 404, 'not_found');
      }

      const m = p.match(/^\/api\/brands\/([^/]+)\/(items|runs|scan)$/);
      if (!m) return fail(res, 404, 'not_found');
      const [, brandId, action] = m;
      if (!ID.test(brandId)) return fail(res, 400, 'bad_brand');
      const brand = await store.getBrand(tenantId, brandId);
      if (!brand) return fail(res, 404, 'not_found');

      if (action === 'items' && method === 'GET') {
        const source = url.searchParams.get('source') || undefined;
        if (source && !sources.byId.has(source)) return fail(res, 400, 'bad_source');
        const q = url.searchParams.get('q') || undefined;
        if (q && q.length > 100) return fail(res, 400, 'bad_query');
        const limit = int(url.searchParams.get('limit'), 50, 1, 100);
        const offset = int(url.searchParams.get('offset'), 0, 0, 10000);
        if (Number.isNaN(limit) || Number.isNaN(offset)) return fail(res, 400, 'bad_paging');
        const items = await store.listItems(tenantId, brandId, { source, q, limit, offset });
        return send(res, 200, { items, next_offset: items.length === limit ? offset + limit : null });
      }
      if (action === 'runs' && method === 'GET') return send(res, 200, { runs: (await store.listRuns(tenantId, brandId, { limit: 50 })).map((r) => ({ ...r, error: publicError(r.error) })) });

      if (action === 'scan' && method === 'POST') {
        if (!isAdmin) return fail(res, 403, 'admin_only');
        const csrf = csrfProblem(req);
        if (csrf) return fail(res, 403, csrf);
        const key = `${tenantId}|${brandId}`;
        if (scanning.has(key)) return fail(res, 429, 'scan_in_progress');
        if (now() - (lastScan.get(key) || 0) < SCAN_COOLDOWN_MS) return fail(res, 429, 'scan_too_soon');
        scanning.add(key);
        try {
          await audit('scan_started', brandId);
          // Day-limited sources (YouTube) need a ledger that survives restarts; until the scheduled job exists they are not run from here.
          const wanted2 = brand.enabled_sources.length ? brand.enabled_sources : sources.list.map((s) => s.id);
          const runnable = wanted2.filter((id) => sources.byId.has(id) && !limitsFor(sources.byId.get(id), env).perDay);
          const skipped = wanted2.filter((id) => !runnable.includes(id));
          const runs = await runScan({ sources, store, quota, tenantId, brand: { ...brand, enabled_sources: runnable }, env, now, fetchImpl, maxPages: 2, log });
          lastScan.set(key, now());
          return send(res, 200, { runs: runs.map((r) => ({ source: r.source, term: r.term, status: r.status, items_found: r.items_found, items_new: r.items_new, error: publicError(r.error) })), skipped_day_limited: skipped });
        } finally {
          scanning.delete(key);
        }
      }
      return fail(res, 405, 'method_not_allowed');
    } catch (e) {
      log(`error ${String((e && e.code) || (e && e.message) || 'unknown').slice(0, 120)}`);
      return fail(res, 500, 'internal_error');
    }
  };
}

module.exports = { createApp, CSP };
