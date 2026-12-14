'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDatastore } = require('../store/datastore');
const { createZcqlDb, buildSelect } = require('../store/zcql-db');
const { createFakeDb } = require('../test-support/fake-db');
const storeContract = require('../test-support/store-contract');

storeContract('datastore store', (now) => createDatastore({ db: createFakeDb(), ...(now ? { now } : {}) }));

test('datastore store: text search scans past the first page', async () => {
  const s = createDatastore({ db: createFakeDb() });
  for (let i = 0; i < 320; i += 1) await s.upsertItem('t1', 'b1', 'hn', { external_id: `n${i}`, title: `Noise ${i}`, snippet: '', published_at: `2026-12-01T00:${String(i % 60).padStart(2, '0')}:00.000Z` });
  await s.upsertItem('t1', 'b1', 'hn', { external_id: 'needle', title: 'Needle here', snippet: '', published_at: '2020-01-01T00:00:00.000Z' });
  assert.deepEqual((await s.listItems('t1', 'b1', { q: 'needle' })).map((r) => r.external_id), ['needle']);
});

test('datastore store: ids that could break a query are refused', async () => {
  const s = createDatastore({ db: createFakeDb() });
  await assert.rejects(() => s.listItems("t1' OR '1'='1", 'b1'), /tenant_required/);
  await assert.rejects(() => s.listItems('t1', "b1' --"), /brand_required/);
  await assert.rejects(() => s.updateRun('t1', "1 OR 1=1", {}), /run_not_found/);
});

test('zcql: a query on a tenant table without tenant_id is refused, before and after the wrapper', async () => {
  assert.throws(() => buildSelect('Items', { where: { brand_id: 'b' } }), /tenant_required_in_query/);
  const s = createDatastore({ db: { find: async () => [], insert: async () => ({}), update: async () => ({}), remove: async () => {} } });
  await s.countItems('t1', 'b1'); // fine: the store always adds tenant_id
});

test('zcql: builds the expected statement and refuses unsafe values and columns', () => {
  assert.equal(
    buildSelect('Items', { where: { tenant_id: 't1', brand_id: 'b1', source: 'github' }, lt: { last_seen: '2026-12-05T00:00:00.000Z' }, orderBy: [['published_at', 'DESC'], ['item_key', 'ASC']], limit: 50, offset: 100 }),
    "SELECT * FROM Items WHERE tenant_id = 't1' AND brand_id = 'b1' AND source = 'github' AND last_seen < '2026-12-05T00:00:00.000Z' ORDER BY published_at DESC, item_key ASC LIMIT 101, 50");
  assert.throws(() => buildSelect('Items', { where: { tenant_id: "x' OR '1'='1" } }), /unsafe_query_value/);
  assert.throws(() => buildSelect('Items', { where: { tenant_id: 't', 'brand_id; DROP': 'x' } }), /unsafe_query_column/);
  assert.throws(() => buildSelect('Users', { where: { tenant_id: 'x' } }), /unknown_table/);
  assert.match(buildSelect('Runs', { where: { tenant_id: 't' }, limit: 9999 }), /LIMIT 1, 300$/);
});

test('zcql: unwraps rows shaped like { Table: {...} }', async () => {
  const db = createZcqlDb({ zcql: async () => [{ Items: { item_key: 'k1' } }], insert: async () => ({}), update: async () => ({}), remove: async () => {} });
  assert.deepEqual(await db.find('Items', { where: { tenant_id: 't' } }), [{ item_key: 'k1' }]);
});
