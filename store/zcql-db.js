'use strict';

// Turns the store's small db interface into ZCQL for Catalyst Data Store.
//
// client = {
//   zcql(sql)             -> Promise<array>   rows shaped like [{ Table: { col: value } }]
//   insert(table, row)    -> Promise<object>  the inserted row, including ROWID
//   update(table, row)    -> Promise<object>  row must include ROWID
//   remove(table, ids)    -> Promise<void>
// }
// The Catalyst SDK is wired to this shape in the app (step A5).
//
// Values are never escaped, they are refused: only ids, hashes, source names and ISO dates may reach a query.

const TABLES = new Set(['Tenants', 'Memberships', 'Brands', 'Items', 'Runs', 'SourceQuota', 'Locks', 'Audit', 'RateLimit', 'Filters']);
const TENANT_SCOPED = new Set(['Memberships', 'Brands', 'Items', 'Runs', 'Audit', 'Filters']);
const COLUMN = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
const SAFE_VALUE = /^[A-Za-z0-9_.:+\- ]{1,100}$/;
const MAX_ROWS = 300; // ZCQL returns at most 300 rows per query
// ZCQL "LIMIT a, b": a is the 1-based first row, b the row count (checked live 2026-12-10), so offset N is written as a = N + 1.

// A tenant table query needs tenant_id. The one exception is Memberships by user_key (find a verified user's tenants).
function scoped(tableName, where) {
  return Boolean(where.tenant_id || (tableName === 'Memberships' && where.user_key));
}

function literal(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v !== 'string' || !SAFE_VALUE.test(v)) throw new Error('unsafe_query_value');
  return `'${v}'`;
}
function column(c) {
  if (typeof c !== 'string' || !COLUMN.test(c)) throw new Error('unsafe_query_column');
  return c;
}
function table(t) {
  if (!TABLES.has(t)) throw new Error('unknown_table');
  return t;
}

function buildSelect(tableName, { where = {}, lt = {}, orderBy = [], limit = 50, offset = 0, columns } = {}) {
  table(tableName);
  if (TENANT_SCOPED.has(tableName) && !scoped(tableName, where)) throw new Error('tenant_required_in_query');
  const conds = [
    ...Object.entries(where).map(([c, v]) => `${column(c)} = ${literal(v)}`),
    ...Object.entries(lt).map(([c, v]) => `${column(c)} < ${literal(v)}`),
  ];
  const order = orderBy.map(([c, dir]) => `${column(c)} ${dir === 'DESC' ? 'DESC' : 'ASC'}`);
  const lim = Math.min(Math.max(Number(limit) || 1, 1), MAX_ROWS);
  const off = Math.max(Number(offset) || 0, 0);
  const cols = columns ? columns.map(column).join(', ') : '*';
  return `SELECT ${cols} FROM ${tableName}${conds.length ? ` WHERE ${conds.join(' AND ')}` : ''}${order.length ? ` ORDER BY ${order.join(', ')}` : ''} LIMIT ${off + 1}, ${lim}`;
}

function createZcqlDb(client) {
  return {
    async find(tableName, opts) {
      const sql = buildSelect(tableName, opts);
      const rows = await client.zcql(sql);
      return rows.map((r) => (r[tableName] ? r[tableName] : r));
    },
    insert: (tableName, row) => client.insert(table(tableName), row),
    update: (tableName, row) => client.update(table(tableName), row),
    remove: (tableName, ids) => client.remove(table(tableName), ids),
  };
}

// Wraps any db so a query on a tenant table without tenant_id fails, whatever the caller does.
function guardTenant(db) {
  return {
    ...db,
    find(tableName, opts = {}) {
      if (TENANT_SCOPED.has(tableName) && !scoped(tableName, opts.where || {})) throw new Error('tenant_required_in_query');
      return db.find(tableName, opts);
    },
  };
}

module.exports = { createZcqlDb, guardTenant, buildSelect, TENANT_SCOPED, MAX_ROWS };
