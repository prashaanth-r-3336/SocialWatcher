'use strict';

// In-memory store used for tests and local runs. Every method takes the tenant first and refuses to run without one.
// The Data Store version must pass the same contract tests (test-support/store-contract.js).
const { ID, cleanBrand, cleanFilter, checkRole, cleanAudit } = require('./brand');

function createMemoryStore({ now = Date.now } = {}) {
  const items = new Map();
  const runs = new Map();
  const tenants = new Map();
  const members = new Map();
  const brands = new Map();
  const filters = new Map();
  let seq = 0;

  const iso = () => new Date(now()).toISOString();
  const need = (tenantId, brandId) => {
    if (typeof tenantId !== 'string' || !tenantId) throw new Error('tenant_required');
    if (brandId !== undefined && (typeof brandId !== 'string' || !brandId)) throw new Error('brand_required');
  };
  const copy = (o) => structuredClone(o);
  const audit = [];

  return {
    async putTenant(tenantId, { name, status = 'active' } = {}) {
      need(tenantId);
      tenants.set(tenantId, { tenant_id: tenantId, name: String(name || tenantId).slice(0, 200), status });
    },
    async listTenants() {
      return [...tenants.values()].map(copy);
    },
    async getTenant(tenantId) {
      need(tenantId);
      return tenants.has(tenantId) ? copy(tenants.get(tenantId)) : null;
    },
    async putMembership(tenantId, userKey, role, label) {
      need(tenantId);
      if (!/^[a-f0-9]{64}$/.test(userKey || '')) throw new Error('bad_user_key');
      const prev = members.get(`${tenantId}|${userKey}`);
      members.set(`${tenantId}|${userKey}`, { tenant_id: tenantId, user_key: userKey, role: checkRole(role), label: String(label === undefined ? (prev && prev.label) || '' : label).slice(0, 100) });
    },
    async putFilter(tenantId, brandId, filter) {
      need(tenantId, brandId);
      const f = cleanFilter(filter);
      const key = `${tenantId}|${brandId}|${f.filter_id}`;
      if (filters.has(key)) throw new Error('duplicate_value');
      filters.set(key, { ...f, tenant_id: tenantId, brand_id: brandId, created_at: iso(), n: (seq += 1) });
    },
    async listFilters(tenantId, brandId) {
      need(tenantId, brandId);
      return [...filters.values()].filter((f) => f.tenant_id === tenantId && f.brand_id === brandId).sort((a, b) => a.n - b.n)
        .map((f) => ({ filter_id: f.filter_id, name: f.name, source: f.source, q: f.q, created_at: f.created_at }));
    },
    async deleteFilter(tenantId, brandId, filterId) {
      need(tenantId, brandId);
      return filters.delete(`${tenantId}|${brandId}|${filterId}`);
    },
    async addAudit(tenantId, entry) {
      need(tenantId);
      audit.push({ ...cleanAudit(entry), tenant_id: tenantId, at: iso() });
    },
    async deleteAuditBefore(tenantId, cutoffIso) {
      need(tenantId);
      const before = audit.length;
      for (let i = audit.length - 1; i >= 0; i -= 1) if (audit[i].tenant_id === tenantId && audit[i].at < cutoffIso) audit.splice(i, 1);
      return before - audit.length;
    },
    async listAudit(tenantId, { limit = 50 } = {}) {
      need(tenantId);
      return audit.filter((a) => a.tenant_id === tenantId).reverse().slice(0, Math.min(Math.max(limit, 1), 100)).map(copy);
    },
    async listMembers(tenantId) {
      need(tenantId);
      return [...members.values()].filter((m) => m.tenant_id === tenantId).map(copy);
    },
    async removeMembership(tenantId, userKey) {
      need(tenantId);
      if (!/^[a-f0-9]{64}$/.test(userKey || '')) throw new Error('bad_user_key');
      return members.delete(`${tenantId}|${userKey}`);
    },
    // The one lookup that is by user, not by tenant: used after sign-in to find which tenants a verified user belongs to.
    async listMembershipsForUser(userKey) {
      if (!/^[a-f0-9]{64}$/.test(userKey || '')) throw new Error('bad_user_key');
      return [...members.values()].filter((m) => m.user_key === userKey).map(copy).sort((a, b) => (a.tenant_id < b.tenant_id ? -1 : 1)); // fixed order: the first is the default team
    },
    async putBrand(tenantId, brand) {
      need(tenantId);
      const b = cleanBrand(brand);
      brands.set(`${tenantId}|${b.brand_id}`, { ...b, tenant_id: tenantId });
    },
    async getBrand(tenantId, brandId) {
      need(tenantId, brandId);
      const b = brands.get(`${tenantId}|${brandId}`);
      return b ? copy(b) : null;
    },
    async listBrands(tenantId) {
      need(tenantId);
      return [...brands.values()].filter((b) => b.tenant_id === tenantId).sort((a, b) => (a.brand_id < b.brand_id ? -1 : 1)).map(copy);
    },

    async upsertItem(tenantId, brandId, source, item) {
      need(tenantId, brandId);
      if (!source || !item || !item.external_id) throw new Error('bad_item');
      const key = [tenantId, brandId, source, item.external_id].join('|');
      const prev = items.get(key);
      items.set(key, {
        ...copy(item), item_key: key, tenant_id: tenantId, brand_id: brandId, source,
        first_seen: prev ? prev.first_seen : iso(), last_seen: iso(),
      });
      return prev ? 'updated' : 'inserted';
    },

    async listItems(tenantId, brandId, { source, q, limit = 50, offset = 0 } = {}) {
      need(tenantId, brandId);
      const needle = q ? String(q).toLowerCase() : '';
      const rows = [...items.values()].filter((r) => r.tenant_id === tenantId && r.brand_id === brandId
        && (!source || r.source === source)
        && (!needle || `${r.title} ${r.snippet}`.toLowerCase().includes(needle)));
      rows.sort((a, b) => {
        if (a.published_at && b.published_at && a.published_at !== b.published_at) return a.published_at < b.published_at ? 1 : -1;
        if (!a.published_at !== !b.published_at) return a.published_at ? -1 : 1;
        return a.item_key < b.item_key ? -1 : 1;
      });
      const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
      return rows.slice(Math.max(Number(offset) || 0, 0), Math.max(Number(offset) || 0, 0) + lim).map(copy);
    },

    async countItems(tenantId, brandId, { source } = {}) {
      need(tenantId, brandId);
      return [...items.values()].filter((r) => r.tenant_id === tenantId && r.brand_id === brandId && (!source || r.source === source)).length;
    },

    // Deletes items of one source that have not been seen in a scan since cutoffIso. Returns how many.
    async deleteItemsNotSeenSince(tenantId, brandId, source, cutoffIso) {
      need(tenantId, brandId);
      let n = 0;
      for (const [k, r] of items) {
        if (r.tenant_id === tenantId && r.brand_id === brandId && r.source === source && r.last_seen < cutoffIso) {
          items.delete(k);
          n += 1;
        }
      }
      return n;
    },

    async createRun(tenantId, brandId, run) {
      need(tenantId, brandId);
      seq += 1;
      const rec = { ...copy(run), run_id: `run_${seq}`, tenant_id: tenantId, brand_id: brandId };
      runs.set(rec.run_id, rec);
      return copy(rec);
    },

    async updateRun(tenantId, runId, patch) {
      need(tenantId);
      const r = runs.get(runId);
      if (!r || r.tenant_id !== tenantId) throw new Error('run_not_found');
      Object.assign(r, copy(patch), { run_id: r.run_id, tenant_id: r.tenant_id, brand_id: r.brand_id });
      return copy(r);
    },

    async deleteRunsBefore(tenantId, cutoffIso) {
      need(tenantId);
      let n = 0;
      for (const [k, r] of runs) if (r.tenant_id === tenantId && r.started_at && r.started_at < cutoffIso) { runs.delete(k); n += 1; }
      return n;
    },

    async listRecentRuns(tenantId, { limit = 200 } = {}) {
      need(tenantId);
      const rows = [...runs.values()].filter((r) => r.tenant_id === tenantId);
      rows.sort((a, b) => Number(b.run_id.slice(4)) - Number(a.run_id.slice(4)));
      return rows.slice(0, Math.min(Math.max(Number(limit) || 200, 1), 200)).map(copy);
    },

    async listRuns(tenantId, brandId, { limit = 50 } = {}) {
      need(tenantId, brandId);
      const rows = [...runs.values()].filter((r) => r.tenant_id === tenantId && r.brand_id === brandId);
      rows.sort((a, b) => Number(b.run_id.slice(4)) - Number(a.run_id.slice(4)));
      return rows.slice(0, Math.min(Math.max(Number(limit) || 50, 1), 200)).map(copy);
    },
  };
}

module.exports = { createMemoryStore };
