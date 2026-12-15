'use strict';

const { makeFetch, makeGetJson } = require('./http');
const { normalizeItem } = require('./item');
const { limitsFor } = require('./registry');
const { rateLimited } = require('./errors');
const { isExcluded } = require('./exclude');

const PAGE_SIZE = 50;
const MAX_ITEMS_PER_PAGE = 200;

const iso = (ms) => new Date(ms).toISOString();
const reason = (e) => String((e && (e.code || e.message)) || 'error').slice(0, 300);

// What a source gets to use. It sees only the environment keys it declared.
function makeContext(src, env, { fetchImpl, now = Date.now, log = () => {} } = {}) {
  const guarded = makeFetch({ hosts: src.hosts, fetchImpl });
  const scoped = {};
  for (const k of src.envKeys || []) if (env[k] !== undefined) scoped[k] = env[k];
  return { fetch: guarded, getJson: makeGetJson(guarded, now), env: scoped, log, rateLimited };
}

// Runs one scan of a brand: for each enabled source and each search term, page through results,
// store new items and record a run row. One source failing or pausing never stops the others.
async function runScan({ sources, store, quota, tenantId, brand, env = {}, now = Date.now, fetchImpl, maxPages = 5, since = null, log = () => {} }) {
  if (typeof tenantId !== 'string' || !tenantId) throw new Error('tenant_required');
  const enabled = Array.isArray(brand.enabled_sources) && brand.enabled_sources.length ? brand.enabled_sources : sources.list.map((s) => s.id);
  const results = [];

  for (const sourceId of enabled) {
    const src = sources.byId.get(sourceId);
    const ctx = src ? makeContext(src, env, { fetchImpl, now, log }) : null;
    const limits = src ? limitsFor(src, env) : null;
    const readiness = src ? src.ready(env) : null;
    let pausedUntil = null; // once a source is throttled, its remaining terms are paused without calling it

    for (const term of brand.terms) {
      const run = await store.createRun(tenantId, brand.brand_id, {
        source: sourceId, term, status: 'running', requests: 0, items_found: 0, items_new: 0, rejected: 0,
        cursor: null, error: null, retry_at: null, started_at: iso(now()), finished_at: null,
      });
      const patch = { requests: 0, items_found: 0, items_new: 0, rejected: 0, cursor: null, error: null, retry_at: null };
      const finish = async (status) => results.push(await store.updateRun(tenantId, run.run_id, { ...patch, status, finished_at: iso(now()) }));

      if (!src) { patch.error = 'unknown_source'; await finish('failed'); continue; }
      if (!readiness.ok) { patch.error = `not_ready: missing ${(readiness.missing || []).join(', ')}`.slice(0, 300); await finish('skipped'); continue; }
      if (pausedUntil) { patch.error = 'source_paused'; patch.retry_at = pausedUntil; await finish('paused'); continue; }

      let cursor = null;
      let status = 'partial'; // stays "partial" only if the page cap ends the loop
      for (let page = 0; page < maxPages; page += 1) {
        const q = await quota.take(src.id, limits);
        if (!q.ok) {
          pausedUntil = iso(now() + q.retryAfterMs);
          patch.error = q.reason; patch.retry_at = pausedUntil; status = 'paused';
          break;
        }
        let res;
        try {
          res = await src.search({ term, since, cursor, limit: PAGE_SIZE }, ctx);
          patch.requests += 1;
        } catch (e) {
          patch.requests += 1;
          if (e && e.code === 'RATE_LIMITED') {
            pausedUntil = iso(now() + e.retryAfterMs);
            patch.error = 'rate_limited'; patch.retry_at = pausedUntil; status = 'paused';
          } else {
            patch.error = reason(e); status = 'failed';
          }
          break;
        }
        if (!res || !Array.isArray(res.items)) { patch.error = 'bad_response'; status = 'failed'; break; }
        for (const raw of res.items.slice(0, MAX_ITEMS_PER_PAGE)) {
          let item;
          try { item = normalizeItem(raw); } catch { patch.rejected += 1; continue; }
          if (isExcluded(item, brand.exclude_terms, brand.exclude_authors)) { patch.rejected += 1; continue; } // dropped before it is stored (ignore word, ignored author or bot account); counted with the rejected items
          const outcome = await store.upsertItem(tenantId, brand.brand_id, sourceId, item);
          patch.items_found += 1;
          if (outcome === 'inserted') patch.items_new += 1;
        }
        cursor = res.next == null ? null : res.next;
        patch.cursor = cursor;
        if (cursor === null) { status = 'done'; break; }
      }
      await finish(status);
    }
  }
  return results;
}

module.exports = { runScan, makeContext };
