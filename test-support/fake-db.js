'use strict';

// In-memory stand-in for the ZCQL db interface, used to run the store contract against store/datastore.js.
// Mimics what was observed on Data Store: equality and "<" filters, ORDER BY with nulls last on DESC, LIMIT offset,count.
// Column rules copied from the live Development tables (checked 2026-12-11). Data Store refuses an insert that leaves a
// mandatory column empty or repeats a unique one, so the fake must too, or a missing key only shows up in the cloud.
const UNIQUE = { Items: ['item_key'], Memberships: ['member_key'], Tenants: ['tenant_id'], Locks: ['lock_key'], SourceQuota: ['quota_key'], Brands: ['brand_key'], Filters: ['filter_key'] };
const MANDATORY = {
  Items: ['item_key', 'tenant_id', 'brand_id', 'source', 'external_id'], Memberships: ['member_key', 'tenant_id', 'user_key'], Tenants: ['tenant_id'],
  Locks: ['lock_key'], SourceQuota: ['quota_key', 'source', 'day'], Brands: ['brand_id', 'tenant_id'], Runs: ['tenant_id', 'brand_id'], Filters: ['filter_key', 'tenant_id', 'brand_id', 'filter_id'],
};

function createFakeDb() {
  const tables = new Map();
  let seq = 552000;
  const rows = (t) => { if (!tables.has(t)) tables.set(t, []); return tables.get(t); };
  const cmp = (a, b) => (a === b ? 0 : a < b ? -1 : 1);
  const val = (r, c) => (c === 'ROWID' ? BigInt(r.ROWID) : r[c] === undefined ? null : r[c]);

  return {
    async find(t, { where = {}, lt = {}, orderBy = [], limit = 50, offset = 0, columns } = {}) {
      let out = rows(t).filter((r) => Object.entries(where).every(([c, v]) => String(val(r, c)) === String(v))
        && Object.entries(lt).every(([c, v]) => val(r, c) !== null && val(r, c) < v));
      out = [...out].sort((a, b) => {
        for (const [c, dir] of orderBy) {
          const x = val(a, c); const y = val(b, c);
          if (x === y) continue;
          if (x === null) return 1;      // nulls last
          if (y === null) return -1;
          return dir === 'DESC' ? -cmp(x, y) : cmp(x, y);
        }
        return 0;
      });
      out = out.slice(offset, offset + Math.min(limit, 300));
      return out.map((r) => (columns ? Object.fromEntries(columns.map((c) => [c, r[c]])) : { ...r }));
    },
    async insert(t, row) {
      for (const c of MANDATORY[t] || []) if (row[c] === undefined || row[c] === null || row[c] === '') throw new Error(`mandatory_missing:${c}`);
      for (const c of UNIQUE[t] || []) if (row[c] !== undefined && row[c] !== null && rows(t).some((r) => r[c] === row[c])) throw new Error('duplicate_value');
      seq += 1;
      const rec = { ...row, ROWID: String(seq) };
      rows(t).push(rec);
      return { ...rec };
    },
    async update(t, row) {
      const r = rows(t).find((x) => x.ROWID === row.ROWID);
      if (!r) throw new Error('row_not_found');
      Object.assign(r, row);
      return { ...r };
    },
    async remove(t, ids) {
      const set = new Set(ids);
      tables.set(t, rows(t).filter((r) => !set.has(r.ROWID)));
    },
  };
}

module.exports = { createFakeDb };
