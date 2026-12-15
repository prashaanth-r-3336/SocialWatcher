'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { runScan } = require('../core/runner');
const { createQuota } = require('../core/quota');
const { enforceRetention } = require('../core/retention');
const { createMemoryStore } = require('../store/memory');
const { makeSource, registryOf, item, jsonResponse, fakeFetch } = require('../test-support/helpers');

const brand = (over = {}) => ({ brand_id: 'b1', terms: ['catalyst'], enabled_sources: null, ...over });
const setup = (sources, opts = {}) => {
  let t = opts.t || Date.parse('2026-12-10T10:00:00Z');
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  return { reg: registryOf(sources), store: createMemoryStore({ now: clock.now }), quota: createQuota({ now: clock.now }), clock };
};
const scan = (s, extra = {}) => runScan({ sources: s.reg, store: s.store, quota: s.quota, tenantId: 't1', brand: brand(), now: s.clock.now, ...extra });

// a source that serves pre-made pages in order
const paged = (id, pages, over = {}) => makeSource({
  id,
  search: async ({ cursor }) => {
    const i = cursor == null ? 0 : Number(cursor);
    return { items: pages[i].map((n) => item(`${id}-${n}`)), next: i + 1 < pages.length ? i + 1 : null };
  },
  ...over,
});

test('pages through a source, stores items, records the run', async () => {
  const s = setup([paged('srca', [[1, 2], [3], [4, 5]])]);
  const [run] = await scan(s);
  assert.equal(run.status, 'done');
  assert.deepEqual([run.requests, run.items_found, run.items_new, run.cursor], [3, 5, 5, null]);
  assert.equal(await s.store.countItems('t1', 'b1'), 5);
  assert.equal((await s.store.listRuns('t1', 'b1')).length, 1);
});

test('scanning again does not duplicate items', async () => {
  const s = setup([paged('srca', [[1, 2, 3]])]);
  await scan(s);
  const [second] = await scan(s);
  assert.deepEqual([second.items_found, second.items_new], [3, 0]);
  assert.equal(await s.store.countItems('t1', 'b1'), 3);
});

test('stops at the page cap and keeps the cursor', async () => {
  const endless = makeSource({ id: 'endless', search: async ({ cursor }) => ({ items: [item(`endless-${cursor || 0}`)], next: (Number(cursor) || 0) + 1 }) });
  const s = setup([endless]);
  const [run] = await scan(s, { maxPages: 3 });
  assert.equal(run.status, 'partial');
  assert.equal(run.cursor, 3);
  assert.equal(run.requests, 3);
});

test('a rate-limited source pauses, its other terms pause too, other sources still run', async () => {
  const throttled = makeSource({ id: 'slow', search: async (_, ctx) => { throw ctx.rateLimited(30000); } });
  const s = setup([throttled, paged('ok', [[1]])]);
  const runs = await scan(s, { brand: brand({ terms: ['one', 'two'] }) });
  const slow = runs.filter((r) => r.source === 'slow');
  assert.deepEqual(slow.map((r) => r.status), ['paused', 'paused']);
  assert.equal(slow[0].error, 'rate_limited');
  assert.equal(slow[0].retry_at, '2026-12-10T10:00:30.000Z');
  assert.equal(slow[1].error, 'source_paused');
  assert.equal(slow[1].requests, 0);
  assert.deepEqual(runs.filter((r) => r.source === 'ok').map((r) => r.status), ['done', 'done']);
});

test('quota exhaustion pauses without calling the source', async () => {
  let calls = 0;
  const src = makeSource({ id: 'quota', limits: { perMinute: 1, perDay: null }, search: async () => { calls += 1; return { items: [], next: null }; } });
  const s = setup([src]);
  const runs = await scan(s, { brand: brand({ terms: ['one', 'two'] }) });
  assert.deepEqual(runs.map((r) => r.status), ['done', 'paused']);
  assert.equal(runs[1].error, 'per_minute');
  assert.equal(calls, 1);
});

test('one failing source does not stop the others, and the reason is short and recorded', async () => {
  const broken = makeSource({ id: 'bad', search: async () => { throw new Error('boom'); } });
  const s = setup([broken, paged('ok', [[1]])]);
  const runs = await scan(s);
  assert.deepEqual(runs.map((r) => [r.source, r.status]), [['bad', 'failed'], ['ok', 'done']]);
  assert.equal(runs[0].error, 'boom');
});

test('bad responses and invalid items are counted, not fatal', async () => {
  const noItems = makeSource({ id: 'noitems', search: async () => ({ next: null }) });
  const mixed = makeSource({ id: 'mixed', search: async () => ({ items: [item(1), { external_id: '2', url: 'ftp://x', title: 't' }, null, item(3)], next: null }) });
  const s = setup([noItems, mixed]);
  const runs = await scan(s);
  assert.deepEqual([runs[0].status, runs[0].error], ['failed', 'bad_response']);
  assert.deepEqual([runs[1].status, runs[1].items_found, runs[1].rejected], ['done', 2, 2]);
});

test('a source that is not ready is skipped, an unknown source is a failed run', async () => {
  const needsKey = makeSource({ id: 'needskey', ready: () => ({ ok: false, missing: ['K_KEY'] }) });
  const s = setup([needsKey]);
  const runs = await scan(s, { brand: brand({ enabled_sources: ['needskey', 'nope'] }) });
  assert.deepEqual(runs.map((r) => [r.source, r.status, r.error]), [['needskey', 'skipped', 'not_ready: missing K_KEY'], ['nope', 'failed', 'unknown_source']]);
});

test('items stay inside their tenant, and a scan without a tenant is refused', async () => {
  const s = setup([paged('srca', [[1, 2]])]);
  await scan(s);
  assert.equal(await s.store.countItems('t1', 'b1'), 2);
  assert.equal(await s.store.countItems('t2', 'b1'), 0);
  await assert.rejects(() => runScan({ sources: s.reg, store: s.store, quota: s.quota, tenantId: '', brand: brand() }), /tenant_required/);
});

test('a source sees only the environment keys it declared and cannot reach undeclared hosts', async () => {
  let seen;
  const src = makeSource({
    id: 'env', envKeys: ['WANTED'],
    search: async (_, ctx) => { seen = ctx.env; await ctx.fetch('https://other.example.net/x'); return { items: [], next: null }; },
  });
  const s = setup([src]);
  const [run] = await scan(s, { env: { WANTED: 'yes', SECRET_OTHER: 'no' }, fetchImpl: fakeFetch(() => jsonResponse({})) });
  assert.deepEqual(seen, { WANTED: 'yes' });
  assert.equal(run.status, 'failed');
  assert.match(run.error, /host_not_allowed/);
});

test('retention deletes stale items only for sources whose terms require it', async () => {
  const limited = paged('yt', [[1, 2]], { terms: { ...makeSource().terms, retentionDays: 30, derivedMetricsAllowed: false } });
  const free = paged('gh', [[1]]);
  const s = setup([limited, free]);
  await scan(s);
  assert.equal(await s.store.countItems('t1', 'b1'), 3);
  s.clock.advance(28 * 86400000);
  assert.deepEqual(await enforceRetention({ store: s.store, sources: s.reg, tenantId: 't1', brandId: 'b1', now: s.clock.now }), { yt: 0 });
  s.clock.advance(2 * 86400000); // 30 days since last seen: inside the one-day margin
  assert.deepEqual(await enforceRetention({ store: s.store, sources: s.reg, tenantId: 't1', brandId: 'b1', now: s.clock.now }), { yt: 2 });
  assert.equal(await s.store.countItems('t1', 'b1', { source: 'gh' }), 1);
});

test('retention keeps items that a later scan refreshed', async () => {
  const limited = paged('yt', [[1, 2]], { terms: { ...makeSource().terms, retentionDays: 30, derivedMetricsAllowed: false } });
  const s = setup([limited]);
  await scan(s);
  s.clock.advance(25 * 86400000);
  await scan(s); // refreshed
  s.clock.advance(10 * 86400000);
  assert.deepEqual(await enforceRetention({ store: s.store, sources: s.reg, tenantId: 't1', brandId: 'b1', now: s.clock.now }), { yt: 0 });
  assert.equal(await s.store.countItems('t1', 'b1'), 2);
});

const { createDurableQuota } = require('../store/durable-quota');
const { createFakeDb } = require('../test-support/fake-db');
const { runTick } = require('../core/tick');

test('durable quota keeps the daily count in the db and survives a new instance', async () => {
  const db = createFakeDb();
  let t = Date.UTC(2026, 11, 10, 12, 0, 0);
  const limits = { perMinute: 100, perDay: 2, dayZone: 'UTC' };
  const a = createDurableQuota({ db, now: () => t });
  assert.equal((await a.take('yt', limits)).ok, true);
  assert.equal((await a.take('yt', limits)).ok, true);
  const b = createDurableQuota({ db, now: () => t }); // a restart: new memory, same table
  const denied = await b.take('yt', limits);
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'per_day');
  t += 86400000; // next UTC day
  assert.equal((await b.take('yt', limits)).ok, true);
  assert.equal((await db.find('SourceQuota', {})).length, 2);
});

test('runTick scans every active brand, applies retention and reports a summary', async () => {
  const store = createMemoryStore();
  await store.putTenant('t1', { name: 'One' });
  await store.putTenant('t2', { name: 'Two', status: 'suspended' });
  await store.putBrand('t1', { brand_id: 'b1', name: 'B1', terms: ['x'], enabled_sources: ['srca'] });
  await store.putBrand('t2', { brand_id: 'b2', name: 'B2', terms: ['x'], enabled_sources: ['srca'] });
  const sources = registryOf([makeSource({ id: 'srca', search: async () => ({ items: [item('one')], next: null }) })]);
  const summary = await runTick({ store, sources, quota: { take: async () => ({ ok: true }) } });
  assert.equal(summary.brands, 1);
  assert.equal(summary.new_items, 1);
  assert.equal(summary.errors.length, 0);
  assert.equal((await store.listRuns('t2', 'b2')).length, 0);
});

test('runTick: teams start in a rotating order, and scan history older than 30 days is deleted', async () => {
  const seen = [];
  const sources = registryOf([makeSource({ id: 'srca', search: async () => ({ items: [], next: null }) })]);
  const mk = async () => {
    const store = createMemoryStore({ now: () => Date.parse('2026-12-10T10:00:00Z') });
    for (const id of ['t1', 't2', 't3']) { await store.putTenant(id, { name: id }); await store.putBrand(id, { brand_id: 'b', name: 'B', terms: ['x'], enabled_sources: ['srca'] }); }
    return store;
  };
  const order = async (day) => {
    seen.length = 0;
    const store = await mk();
    const origList = store.listBrands.bind(store);
    store.listBrands = async (t) => { seen.push(t); return origList(t); };
    await runTick({ store, sources, quota: { take: async () => ({ ok: true }) }, now: () => day * 86400000 });
    return seen.slice();
  };
  const d = 20800;
  const a = await order(d); const b = await order(d + 1);
  assert.equal(a.length, 3);
  assert.notEqual(a[0], b[0]);
  assert.deepEqual([...a].sort(), ['t1', 't2', 't3']);

  const store = await mk();
  const old = await store.createRun('t1', 'b', { source: 'srca', status: 'done', started_at: '2026-10-01T00:00:00.000Z' });
  const fresh = await store.createRun('t1', 'b', { source: 'srca', status: 'done', started_at: '2026-12-05T00:00:00.000Z' });
  const other = await store.createRun('t2', 'b', { source: 'srca', status: 'done', started_at: '2026-10-01T00:00:00.000Z' });
  const summary = await runTick({ store, sources, quota: { take: async () => ({ ok: true }) }, now: () => Date.parse('2026-12-10T10:00:00Z') });
  assert.equal(summary.runs_deleted, 2); // t1's old run and t2's old run: each team's own history is cleaned
  const ids = (await store.listRecentRuns('t1')).map((r) => r.run_id);
  assert.ok(!ids.includes(old.run_id));
  assert.ok(ids.includes(fresh.run_id));
  assert.equal((await store.listRecentRuns('t2')).some((r) => r.run_id === other.run_id), false);
});

test('purgeRateLimit removes only expired counters; limiter rows carry an expiry', async () => {
  const { createDurableLimiter, purgeRateLimit } = require('../store/durable-limit');
  const rows = [];
  const db = {
    find: async (_t, q) => (q.lt ? rows.filter((r) => r.expires < Object.values(q.lt)[0]).slice(0, 100) : rows.filter((r) => r.bucket === q.where.bucket).slice(0, 1)),
    insert: async (_t, r) => { rows.push({ ROWID: String(rows.length + 1), ...r }); },
    update: async (_t, r) => { Object.assign(rows.find((x) => x.ROWID === r.ROWID), r); },
    remove: async (_t, ids) => { for (const id of ids) rows.splice(rows.findIndex((x) => x.ROWID === id), 1); },
  };
  let t = Date.parse('2026-12-10T10:30:00Z');
  const lim = createDurableLimiter({ db, now: () => t });
  await lim.check('w:a', 5, 3600000);
  t += 3 * 3600000;
  await lim.check('w:b', 5, 3600000);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => /^\d{4}-\d\d-\d\dT/.test(r.expires)));
  assert.equal(await purgeRateLimit({ db, now: () => t }), 1);
  assert.deepEqual(rows.map((r) => r.bucket.split(':')[1]), ['b']);
});

test('durable quota: two processes creating the same day row at once end up on one row and one shared count', async () => {
  const { createFakeDb } = require('../test-support/fake-db');
  const { createDurableQuota } = require('../store/durable-quota');
  const db = createFakeDb();
  const realFind = db.find.bind(db);
  let hide = true; // the first read of each process misses the row the other is about to insert
  db.find = async (t, q) => (t === 'SourceQuota' && hide ? (hide = false, []) : realFind(t, q));
  const now = () => Date.parse('2026-12-11T10:00:00Z');
  const a = createDurableQuota({ db, now });
  const b = createDurableQuota({ db, now });
  await db.insert('SourceQuota', { quota_key: '2026-12-11:yt', day: '2026-12-11', source: 'yt', used: 1 }); // the other process won
  const r = await a.take('yt', { perMinute: 100, perDay: 2 });
  assert.equal(r.ok, true); // lost the insert race, counted on the winner's row: 1 -> 2
  assert.equal((await b.take('yt', { perMinute: 100, perDay: 2 })).ok, false); // 2 of 2 used
  const rows = await realFind('SourceQuota', { where: { source: 'yt' } });
  assert.equal(rows.length, 1);
  assert.equal(Number(rows[0].used), 2);
});

test('items that mention an exclude word are dropped before storing, ignoring case, and counted as rejected', async () => {
  const src = makeSource({ id: 'srcx', search: async () => ({ items: [item('x-1', { title: 'Catalyst job opening' }), item('x-2', { title: 'Great Catalyst demo' }), item('x-3', { title: 'plain', snippet: 'a CAREERS page' })], next: null }) });
  const s = setup([src]);
  const [run] = await scan(s, { brand: brand({ exclude_terms: ['job', 'careers'] }) });
  assert.deepEqual([run.items_found, run.items_new, run.rejected], [1, 1, 2]);
  assert.deepEqual((await s.store.listItems('t1', 'b1')).map((r) => r.title), ['Great Catalyst demo']);
});

test('items from bot accounts and from ignored authors are dropped before storing and counted as rejected', async () => {
  const src = makeSource({ id: 'srcy', search: async () => ({ items: [item('y-1', { title: 'bump', author: 'github-actions[bot]' }), item('y-2', { title: 'by a listed author', author: 'Noisy-User' }), item('y-3', { title: 'by a person', author: 'Real-Dev' }), item('y-4', { title: 'no author given' })], next: null }) });
  const s = setup([src]);
  const [run] = await scan(s, { brand: brand({ exclude_authors: ['noisy-user'] }) });
  assert.deepEqual([run.items_found, run.items_new, run.rejected], [2, 2, 2]);
  assert.deepEqual((await s.store.listItems('t1', 'b1')).map((r) => r.title).sort(), ['by a person', 'no author given']);
});
