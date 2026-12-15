'use strict';

// Store on Catalyst Data Store, behind the same methods as store/memory.js.
// Data Store has no row-level tenant isolation, so every query carries tenant_id and guardTenant refuses any that does not.
const crypto = require('node:crypto');
const { guardTenant, MAX_ROWS } = require('./zcql-db');
const { cleanBrand, cleanFilter, checkRole, cleanAudit } = require('./brand');

const MAX_PURGE_PAGES = 50; // 100 rows a page: at most 5000 rows removed per call
const SEARCH_SCAN_CAP = 1500; // text search runs here, not in ZCQL (LIKE did not match on these columns), so it looks at the newest 1500 rows
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function createDatastore({ db: rawDb, now = Date.now }) {
  const db = guardTenant(rawDb);
  const iso = () => new Date(now()).toISOString();
  const need = (tenantId, brandId) => {
    if (typeof tenantId !== 'string' || !ID.test(tenantId)) throw new Error('tenant_required');
    if (brandId !== undefined && (typeof brandId !== 'string' || !ID.test(brandId))) throw new Error('brand_required');
  };

  const itemKey = (t, b, s, e) => crypto.createHash('sha256').update([t, b, s, e].join('|')).digest('hex');
  const cut = (v, n) => (v == null ? null : String(v).slice(0, n));

  const toRow = (t, b, source, item) => ({
    tenant_id: t, brand_id: b, source,
    external_id: cut(item.external_id, 200), url: cut(item.url, 10000), link: cut(item.link, 10000),
    title: cut(item.title, 255), snippet: cut(item.snippet, 10000), author: cut(item.author, 100), author_url: cut(item.author_url, 10000),
    published_at: item.published_at || null, metrics_json: JSON.stringify(item.metrics || {}), kind: cut(item.kind, 20),
  });
  const fromRow = (r) => {
    let metrics = {};
    try { metrics = JSON.parse(r.metrics_json || '{}'); } catch { metrics = {}; }
    return {
      item_key: r.item_key, tenant_id: r.tenant_id, brand_id: r.brand_id, source: r.source, external_id: r.external_id,
      url: r.url, link: r.link, title: r.title, snippet: r.snippet, author: r.author, author_url: r.author_url,
      published_at: r.published_at || null, metrics, kind: r.kind, first_seen: r.first_seen, last_seen: r.last_seen,
    };
  };
  const runFromRow = (r) => {
    let cursor = null;
    try { cursor = r.cursor_json ? JSON.parse(r.cursor_json) : null; } catch { cursor = null; }
    return {
      run_id: String(r.ROWID), tenant_id: r.tenant_id, brand_id: r.brand_id, source: r.source, term: r.term, status: r.status,
      requests: Number(r.requests) || 0, items_found: Number(r.items_found) || 0, items_new: Number(r.items_new) || 0, rejected: Number(r.rejected) || 0,
      cursor, error: r.error || null, retry_at: r.retry_at || null, started_at: r.started_at || null, finished_at: r.finished_at || null,
    };
  };
  const runToRow = (run) => {
    const row = {};
    for (const k of ['source', 'term', 'status', 'retry_at', 'started_at', 'finished_at']) if (k in run) row[k] = cut(run[k], k === 'term' ? 255 : 40);
    for (const k of ['requests', 'items_found', 'items_new', 'rejected']) if (k in run) row[k] = Number(run[k]) || 0;
    if ('error' in run) row.error = cut(run.error, 255);
    if ('cursor' in run) row.cursor_json = run.cursor == null ? null : JSON.stringify(run.cursor);
    return row;
  };

  const parse = (j) => { try { const v = JSON.parse(j || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
  const brandFromRow = (r) => ({ brand_id: r.brand_id, tenant_id: r.tenant_id, name: r.name, terms: parse(r.terms_json), exclude_terms: parse(r.exclude_json), exclude_authors: parse(r.exclude_authors_json), enabled_sources: parse(r.sources_json), status: r.status || 'active' });

  return {
    async putTenant(tenantId, { name, status = 'active' } = {}) {
      need(tenantId);
      const [prev] = await db.find('Tenants', { where: { tenant_id: tenantId }, limit: 1 });
      const row = { tenant_id: tenantId, name: cut(name || tenantId, 200), status: cut(status, 20) };
      if (prev) await db.update('Tenants', { ...row, ROWID: prev.ROWID });
      else await db.insert('Tenants', row);
    },
    async listTenants() {
      const rows = await db.find('Tenants', { orderBy: [['ROWID', 'ASC']], limit: MAX_ROWS });
      return rows.map((r) => ({ tenant_id: r.tenant_id, name: r.name, status: r.status }));
    },
    async getTenant(tenantId) {
      need(tenantId);
      const [r] = await db.find('Tenants', { where: { tenant_id: tenantId }, limit: 1 });
      return r ? { tenant_id: r.tenant_id, name: r.name, status: r.status } : null;
    },
    async putMembership(tenantId, userKey, role, label) {
      need(tenantId);
      if (!/^[a-f0-9]{64}$/.test(userKey || '')) throw new Error('bad_user_key');
      const memberKey = `${tenantId}|${userKey}`;
      const [prev] = await db.find('Memberships', { where: { tenant_id: tenantId, user_key: userKey }, limit: 1 });
      const row = { member_key: memberKey, tenant_id: tenantId, user_key: userKey, role: checkRole(role), label: cut(label === undefined ? (prev && prev.label) || '' : label, 100) };
      if (prev) await db.update('Memberships', { ...row, ROWID: prev.ROWID });
      else await db.insert('Memberships', row);
    },
    async addAudit(tenantId, entry) {
      need(tenantId);
      await db.insert('Audit', { ...cleanAudit(entry), tenant_id: tenantId, at: iso() });
    },
    // Audit entries are kept a long time (the caller chooses how long), but not forever.
    async deleteAuditBefore(tenantId, cutoffIso) {
      need(tenantId);
      let total = 0;
      for (let i = 0; i < MAX_PURGE_PAGES; i += 1) {
        const page = await db.find('Audit', { where: { tenant_id: tenantId }, lt: { at: cutoffIso }, columns: ['ROWID'], limit: 100 });
        if (!page.length) return total;
        await db.remove('Audit', page.map((r) => String(r.ROWID)));
        total += page.length;
      }
      return total;
    },
    async listAudit(tenantId, { limit = 50 } = {}) {
      need(tenantId);
      const rows = await db.find('Audit', { where: { tenant_id: tenantId }, orderBy: [['at', 'DESC'], ['ROWID', 'DESC']], limit: Math.min(Math.max(limit, 1), 100) });
      return rows.map((r) => ({ tenant_id: r.tenant_id, at: r.at, actor_label: r.actor_label || '', action: r.action, target: r.target || '', detail: r.detail || '' }));
    },
    async listMembers(tenantId) {
      need(tenantId);
      const rows = await db.find('Memberships', { where: { tenant_id: tenantId }, orderBy: [['ROWID', 'ASC']], limit: 100 });
      return rows.map((r) => ({ tenant_id: r.tenant_id, user_key: r.user_key, role: r.role, label: r.label || '' }));
    },
    async removeMembership(tenantId, userKey) {
      need(tenantId);
      if (!/^[a-f0-9]{64}$/.test(userKey || '')) throw new Error('bad_user_key');
      const [prev] = await db.find('Memberships', { where: { tenant_id: tenantId, user_key: userKey }, limit: 1 });
      if (!prev) return false;
      await db.remove('Memberships', [prev.ROWID]);
      return true;
    },
    async listMembershipsForUser(userKey) {
      if (!/^[a-f0-9]{64}$/.test(userKey || '')) throw new Error('bad_user_key');
      const rows = await db.find('Memberships', { where: { user_key: userKey }, limit: 100 });
      return rows.map((r) => ({ tenant_id: r.tenant_id, user_key: r.user_key, role: r.role })).sort((a, b) => (a.tenant_id < b.tenant_id ? -1 : 1)); // fixed order: the first is the default team
    },
    async putBrand(tenantId, brand) {
      need(tenantId);
      const b = cleanBrand(brand);
      const [prev] = await db.find('Brands', { where: { tenant_id: tenantId, brand_id: b.brand_id }, limit: 1 });
      const row = { brand_key: `${tenantId}:${b.brand_id}`, brand_id: b.brand_id, tenant_id: tenantId, name: b.name, terms_json: JSON.stringify(b.terms), exclude_json: JSON.stringify(b.exclude_terms), exclude_authors_json: JSON.stringify(b.exclude_authors), sources_json: JSON.stringify(b.enabled_sources), status: b.status };
      if (prev) await db.update('Brands', { ...row, ROWID: prev.ROWID });
      else await db.insert('Brands', row);
    },
    async getBrand(tenantId, brandId) {
      need(tenantId, brandId);
      const [r] = await db.find('Brands', { where: { tenant_id: tenantId, brand_id: brandId }, limit: 1 });
      return r ? brandFromRow(r) : null;
    },
    async putFilter(tenantId, brandId, filter) {
      need(tenantId, brandId);
      const f = cleanFilter(filter);
      await db.insert('Filters', { filter_key: `${tenantId}:${brandId}:${f.filter_id}`, filter_id: f.filter_id, tenant_id: tenantId, brand_id: brandId, name: f.name, source: f.source, q: f.q, created_by: f.created_by, created_at: iso() });
    },
    async listFilters(tenantId, brandId) {
      need(tenantId, brandId);
      const rows = await db.find('Filters', { where: { tenant_id: tenantId, brand_id: brandId }, orderBy: [['created_at', 'ASC'], ['filter_id', 'ASC']], limit: 100 });
      return rows.map((r) => ({ filter_id: r.filter_id, name: r.name, source: r.source || '', q: r.q || '', created_at: r.created_at }));
    },
    async deleteFilter(tenantId, brandId, filterId) {
      need(tenantId, brandId);
      if (!/^[a-f0-9]{10}$/.test(filterId || '')) throw new Error('bad_filter');
      const [row] = await db.find('Filters', { where: { tenant_id: tenantId, brand_id: brandId, filter_id: filterId }, columns: ['ROWID'], limit: 1 });
      if (!row) return false;
      await db.remove('Filters', [String(row.ROWID)]);
      return true;
    },
    async listBrands(tenantId) {
      need(tenantId);
      return (await db.find('Brands', { where: { tenant_id: tenantId }, orderBy: [['brand_id', 'ASC']], limit: 200 })).map(brandFromRow);
    },

    async upsertItem(tenantId, brandId, source, item) {
      need(tenantId, brandId);
      if (!source || !item || !item.external_id) throw new Error('bad_item');
      const key = itemKey(tenantId, brandId, source, item.external_id);
      const [prev] = await db.find('Items', { where: { tenant_id: tenantId, brand_id: brandId, item_key: key }, limit: 1 });
      const row = { ...toRow(tenantId, brandId, source, item), item_key: key, last_seen: iso() };
      if (prev) {
        await db.update('Items', { ...row, ROWID: prev.ROWID, first_seen: prev.first_seen });
        return 'updated';
      }
      await db.insert('Items', { ...row, first_seen: row.last_seen });
      return 'inserted';
    },

    async listItems(tenantId, brandId, { source, q, limit = 50, offset = 0 } = {}) {
      need(tenantId, brandId);
      const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
      const off = Math.max(Number(offset) || 0, 0);
      const where = { tenant_id: tenantId, brand_id: brandId, ...(source ? { source } : {}) };
      const orderBy = [['published_at', 'DESC'], ['item_key', 'ASC']];
      if (!q) return (await db.find('Items', { where, orderBy, limit: lim, offset: off })).map(fromRow);

      const needle = String(q).toLowerCase();
      const hits = [];
      for (let at = 0; at < SEARCH_SCAN_CAP && hits.length < off + lim; at += MAX_ROWS) {
        const page = await db.find('Items', { where, orderBy, limit: MAX_ROWS, offset: at });
        for (const r of page) if (`${r.title || ''} ${r.snippet || ''}`.toLowerCase().includes(needle)) hits.push(r);
        if (page.length < MAX_ROWS) break;
      }
      return hits.slice(off, off + lim).map(fromRow);
    },

    async countItems(tenantId, brandId, { source } = {}) {
      need(tenantId, brandId);
      const where = { tenant_id: tenantId, brand_id: brandId, ...(source ? { source } : {}) };
      let n = 0;
      for (let at = 0; ; at += MAX_ROWS) {
        const page = await db.find('Items', { where, columns: ['ROWID'], limit: MAX_ROWS, offset: at });
        n += page.length;
        if (page.length < MAX_ROWS) return n;
      }
    },

    async deleteItemsNotSeenSince(tenantId, brandId, source, cutoffIso) {
      need(tenantId, brandId);
      let total = 0;
      for (let i = 0; i < MAX_PURGE_PAGES; i += 1) { // capped: the next daily pass carries on
        const page = await db.find('Items', { where: { tenant_id: tenantId, brand_id: brandId, source }, lt: { last_seen: cutoffIso }, columns: ['ROWID'], limit: 100 });
        if (!page.length) return total;
        await db.remove('Items', page.map((r) => String(r.ROWID)));
        total += page.length;
      }
      return total;
    },

    // Old scan history is not kept forever: removes runs that started before the cutoff, across all of the team's brands.
    async deleteRunsBefore(tenantId, cutoffIso) {
      need(tenantId);
      let total = 0;
      for (let i = 0; i < MAX_PURGE_PAGES; i += 1) {
        const page = await db.find('Runs', { where: { tenant_id: tenantId }, lt: { started_at: cutoffIso }, columns: ['ROWID'], limit: 100 });
        if (!page.length) return total;
        await db.remove('Runs', page.map((r) => String(r.ROWID)));
        total += page.length;
      }
      return total;
    },

    async createRun(tenantId, brandId, run) {
      need(tenantId, brandId);
      const row = await db.insert('Runs', { ...runToRow(run), tenant_id: tenantId, brand_id: brandId });
      return runFromRow(row);
    },

    async updateRun(tenantId, runId, patch) {
      need(tenantId);
      if (!/^\d{1,20}$/.test(String(runId))) throw new Error('run_not_found');
      const [prev] = await db.find('Runs', { where: { tenant_id: tenantId, ROWID: String(runId) }, limit: 1 });
      if (!prev) throw new Error('run_not_found');
      return runFromRow(await db.update('Runs', { ...prev, ...runToRow(patch), ROWID: prev.ROWID }));
    },

    async listRecentRuns(tenantId, { limit = 200 } = {}) {
      need(tenantId);
      const rows = await db.find('Runs', { where: { tenant_id: tenantId }, orderBy: [['ROWID', 'DESC']], limit: Math.min(Math.max(Number(limit) || 200, 1), 200) });
      return rows.map(runFromRow);
    },

    async listRuns(tenantId, brandId, { limit = 50 } = {}) {
      need(tenantId, brandId);
      const rows = await db.find('Runs', { where: { tenant_id: tenantId, brand_id: brandId }, orderBy: [['ROWID', 'DESC']], limit: Math.min(Math.max(Number(limit) || 50, 1), 200) });
      return rows.map(runFromRow);
    },
  };
}

module.exports = { createDatastore };
