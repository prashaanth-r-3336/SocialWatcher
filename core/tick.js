'use strict';

const { runScan } = require('./runner');
const { enforceRetention } = require('./retention');

const RUN_KEEP_DAYS = 30;
const AUDIT_KEEP_DAYS = 400;

// Sources see only the keys they declare; pass just those from the process environment.
function sourceEnv(sources, processEnv) {
  const env = {};
  for (const s of sources.list) for (const k of s.envKeys || []) if (processEnv[k]) env[k] = processEnv[k];
  return env;
}

// One scheduled pass: scan every active brand of every active tenant, then delete items a source's terms no longer allow.
// One brand failing never stops the others. Returns a small summary the job logs.
async function runTick({ store, sources, quota, env = {}, now = Date.now, fetchImpl, maxPages = 3, log = () => {} }) {
  const summary = { brands: 0, runs: 0, new_items: 0, paused: 0, failed: 0, deleted: 0, runs_deleted: 0, audit_deleted: 0, errors: [] };
  // Teams are visited in a fixed order that moves by one each day, so the same team never always gets first use of a shared daily quota.
  const all = (await store.listTenants()).slice().sort((a, b) => (a.tenant_id < b.tenant_id ? -1 : 1));
  const start = all.length ? Math.floor(now() / 86400000) % all.length : 0;
  for (const tenant of [...all.slice(start), ...all.slice(0, start)]) {
    if (tenant.status && tenant.status !== 'active') continue;
    try { summary.runs_deleted += await store.deleteRunsBefore(tenant.tenant_id, new Date(now() - RUN_KEEP_DAYS * 86400000).toISOString()); } catch (e) { summary.errors.push(`${tenant.tenant_id}/runs_cleanup`); }
    try { summary.audit_deleted += await store.deleteAuditBefore(tenant.tenant_id, new Date(now() - AUDIT_KEEP_DAYS * 86400000).toISOString()); } catch (e) { summary.errors.push(`${tenant.tenant_id}/audit_cleanup`); }
    for (const brand of await store.listBrands(tenant.tenant_id)) {
      if (brand.status && brand.status !== 'active') continue;
      summary.brands += 1;
      try {
        const runs = await runScan({ sources, store, quota, tenantId: tenant.tenant_id, brand, env, now, fetchImpl, maxPages, log });
        for (const r of runs) {
          summary.runs += 1;
          summary.new_items += Number(r.items_new) || 0;
          if (r.status === 'paused') summary.paused += 1;
          if (r.status === 'failed') summary.failed += 1;
        }
        const deleted = await enforceRetention({ store, sources, tenantId: tenant.tenant_id, brandId: brand.brand_id, now });
        summary.deleted += Object.values(deleted).reduce((a, n) => a + (Number(n) || 0), 0);
      } catch (e) {
        summary.errors.push(`${tenant.tenant_id}/${brand.brand_id}: ${String((e && e.message) || e).slice(0, 120)}`);
      }
    }
  }
  return summary;
}

module.exports = { runTick, sourceEnv };
