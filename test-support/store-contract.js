'use strict';

// Behaviour every store implementation must have. Call with a function that returns a fresh store.
const test = require('node:test');
const assert = require('node:assert/strict');

const it = (id, over = {}) => ({ external_id: id, url: `https://example.com/${id}`, title: `Title ${id}`, snippet: 'about cats', author: 'a', published_at: null, metrics: {}, kind: 'post', ...over });

const { userKeyOf } = require('../store/brand');

module.exports = function storeContract(label, makeStore) {
  test(`${label}: every method refuses to run without a tenant`, async () => {
    const s = makeStore();
    await assert.rejects(() => s.upsertItem('', 'b', 'x', it('1')), /tenant_required/);
    await assert.rejects(() => s.listItems(undefined, 'b'), /tenant_required/);
    await assert.rejects(() => s.countItems(null, 'b'), /tenant_required/);
    await assert.rejects(() => s.createRun('', 'b', {}), /tenant_required/);
    await assert.rejects(() => s.listRuns('', 'b'), /tenant_required/);
    await assert.rejects(() => s.deleteItemsNotSeenSince('', 'b', 'x', 'c'), /tenant_required/);
    await assert.rejects(() => s.updateRun('', 'r', {}), /tenant_required/);
  });

  test(`${label}: upsert inserts once, then updates and keeps first_seen`, async () => {
    let t = Date.parse('2026-12-01T00:00:00Z');
    const s = makeStore(() => t);
    assert.equal(await s.upsertItem('t1', 'b1', 'hn', it('1')), 'inserted');
    t += 86400000;
    assert.equal(await s.upsertItem('t1', 'b1', 'hn', it('1', { title: 'New title' })), 'updated');
    const [row] = await s.listItems('t1', 'b1');
    assert.equal(row.title, 'New title');
    assert.equal(row.first_seen, '2026-12-01T00:00:00.000Z');
    assert.equal(row.last_seen, '2026-12-02T00:00:00.000Z');
    assert.equal(await s.countItems('t1', 'b1'), 1);
  });

  test(`${label}: tenants and brands cannot see each other's items`, async () => {
    const s = makeStore();
    await s.upsertItem('t1', 'b1', 'hn', it('1'));
    await s.upsertItem('t2', 'b1', 'hn', it('1', { title: 'Other tenant' }));
    await s.upsertItem('t1', 'b2', 'hn', it('1', { title: 'Other brand' }));
    assert.deepEqual((await s.listItems('t1', 'b1')).map((r) => r.title), ['Title 1']);
    assert.deepEqual((await s.listItems('t2', 'b1')).map((r) => r.title), ['Other tenant']);
    assert.deepEqual((await s.listItems('t1', 'b2')).map((r) => r.title), ['Other brand']);
    assert.equal((await s.listItems('t3', 'b1')).length, 0);
  });

  test(`${label}: filters by source and text, newest first, with limit and offset`, async () => {
    const s = makeStore();
    await s.upsertItem('t1', 'b1', 'hn', it('1', { published_at: '2026-12-01T00:00:00.000Z', title: 'Old dogs' }));
    await s.upsertItem('t1', 'b1', 'hn', it('2', { published_at: '2026-12-03T00:00:00.000Z' }));
    await s.upsertItem('t1', 'b1', 'github', it('3', { published_at: '2026-12-02T00:00:00.000Z' }));
    await s.upsertItem('t1', 'b1', 'github', it('4', { published_at: null }));
    assert.deepEqual((await s.listItems('t1', 'b1')).map((r) => r.external_id), ['2', '3', '1', '4']);
    assert.deepEqual((await s.listItems('t1', 'b1', { source: 'github' })).map((r) => r.external_id), ['3', '4']);
    assert.deepEqual((await s.listItems('t1', 'b1', { q: 'DOGS' })).map((r) => r.external_id), ['1']);
    assert.deepEqual((await s.listItems('t1', 'b1', { limit: 2, offset: 1 })).map((r) => r.external_id), ['3', '1']);
  });

  test(`${label}: deleteItemsNotSeenSince removes only stale items of that source`, async () => {
    let t = Date.parse('2026-12-01T00:00:00Z');
    const s = makeStore(() => t);
    await s.upsertItem('t1', 'b1', 'youtube', it('old'));
    await s.upsertItem('t1', 'b1', 'github', it('oldgh'));
    t += 20 * 86400000;
    await s.upsertItem('t1', 'b1', 'youtube', it('fresh'));
    const cutoff = new Date(t - 10 * 86400000).toISOString();
    assert.equal(await s.deleteItemsNotSeenSince('t1', 'b1', 'youtube', cutoff), 1);
    assert.deepEqual((await s.listItems('t1', 'b1', { source: 'youtube' })).map((r) => r.external_id), ['fresh']);
    assert.equal(await s.countItems('t1', 'b1', { source: 'github' }), 1);
    assert.equal(await s.deleteItemsNotSeenSince('t2', 'b1', 'youtube', cutoff), 0);
  });

  test(`${label}: runs are tenant-scoped and listed newest first`, async () => {
    const s = makeStore();
    const r1 = await s.createRun('t1', 'b1', { source: 'hn', status: 'running' });
    const r2 = await s.createRun('t1', 'b1', { source: 'github', status: 'running' });
    await s.updateRun('t1', r1.run_id, { status: 'done' });
    await assert.rejects(() => s.updateRun('t2', r1.run_id, { status: 'failed' }), /run_not_found/);
    const rows = await s.listRuns('t1', 'b1');
    assert.deepEqual(rows.map((r) => r.run_id), [r2.run_id, r1.run_id]);
    assert.equal(rows[1].status, 'done');
    assert.equal((await s.listRuns('t2', 'b1')).length, 0);
  });

  test(`${label}: recent runs span every brand of one tenant, newest first`, async () => {
    const s = makeStore();
    const a = await s.createRun('t1', 'b1', { source: 'hn', status: 'done' });
    const b = await s.createRun('t1', 'b2', { source: 'github', status: 'done' });
    await s.createRun('t2', 'b1', { source: 'hn', status: 'done' });
    assert.deepEqual((await s.listRecentRuns('t1')).map((r) => r.run_id), [b.run_id, a.run_id]);
    assert.equal((await s.listRecentRuns('t1', { limit: 1 })).length, 1);
    await assert.rejects(() => s.listRecentRuns(''), /tenant_required/);
  });

  test(`${label}: a brand keeps its ignore words, and a brand saved without them has none`, async () => {
    const s = makeStore();
    await s.putBrand('t1', { brand_id: 'b1', name: 'One', terms: ['a'], exclude_terms: ['x', 'y'], enabled_sources: [] });
    await s.putBrand('t1', { brand_id: 'b2', name: 'Two', terms: ['a'], enabled_sources: [] });
    assert.deepEqual((await s.getBrand('t1', 'b1')).exclude_terms, ['x', 'y']);
    assert.deepEqual((await s.getBrand('t1', 'b2')).exclude_terms, []);
    await s.putBrand('t1', { brand_id: 'b1', name: 'One', terms: ['a'], exclude_terms: [], enabled_sources: [] });
    assert.deepEqual((await s.getBrand('t1', 'b1')).exclude_terms, []);
    await s.putBrand('t1', { brand_id: 'b1', name: 'One', terms: ['a'], exclude_authors: ['Some-Bot-Fork', 'x'], enabled_sources: [] });
    assert.deepEqual((await s.getBrand('t1', 'b1')).exclude_authors, ['Some-Bot-Fork', 'x']);
    assert.deepEqual((await s.getBrand('t1', 'b2')).exclude_authors, []);
  });

  test(`${label}: saved filters are kept per brand and team, listed oldest first, and deleted only inside their own team`, async () => {
    const s = makeStore();
    const by = userKeyOf('a@example.com');
    await s.putFilter('t1', 'b1', { filter_id: 'aaaaaaaaaa', name: 'GitHub only', source: 'github', q: '', created_by: by });
    await s.putFilter('t1', 'b1', { filter_id: 'bbbbbbbbbb', name: 'Outages', source: '', q: 'outage' });
    await s.putFilter('t1', 'b2', { filter_id: 'cccccccccc', name: 'Other brand', source: 'github', q: '' });
    await s.putFilter('t2', 'b1', { filter_id: 'aaaaaaaaaa', name: 'Other team, same id', source: 'hackernews', q: '' });
    assert.deepEqual((await s.listFilters('t1', 'b1')).map((f) => f.name), ['GitHub only', 'Outages']);
    assert.deepEqual((await s.listFilters('t1', 'b1')).map((f) => [f.source, f.q]), [['github', ''], ['', 'outage']]);
    assert.deepEqual((await s.listFilters('t2', 'b1')).map((f) => f.name), ['Other team, same id']);
    assert.equal((await s.listFilters('t1', 'b1'))[0].created_by, undefined); // who saved it is not handed out
    await assert.rejects(() => s.putFilter('t1', 'b1', { filter_id: 'aaaaaaaaaa', name: 'Again', source: 'github' })); // same id twice in one brand
    assert.equal(await s.deleteFilter('t1', 'b2', 'aaaaaaaaaa'), false); // wrong brand
    assert.equal(await s.deleteFilter('t2', 'b1', 'bbbbbbbbbb'), false); // wrong team
    assert.equal(await s.deleteFilter('t1', 'b1', 'aaaaaaaaaa'), true);
    assert.deepEqual((await s.listFilters('t1', 'b1')).map((f) => f.name), ['Outages']);
    assert.equal((await s.listFilters('t2', 'b1')).length, 1); // the other team's same-id filter is untouched
    await assert.rejects(() => s.putFilter('', 'b1', { filter_id: 'dddddddddd', name: 'x', source: 'github' }), /tenant_required/);
    await assert.rejects(() => s.putFilter('t1', 'b1', { filter_id: 'dddddddddd', name: 'x' }), /empty_filter/);
    await assert.rejects(() => s.putFilter('t1', 'b1', { filter_id: 'dddddddddd', name: '', source: 'github' }), /bad_name/);
    await assert.rejects(() => s.putFilter('t1', 'b1', { filter_id: 'zz', name: 'x', source: 'github' }), /bad_filter/);
  });

  test(`${label}: two teams can use the same brand id without touching each other`, async () => {
    const s = makeStore();
    await s.putBrand('t1', { brand_id: 'catalyst', name: 'One', terms: ['a'], enabled_sources: ['hackernews'] });
    await s.putBrand('t2', { brand_id: 'catalyst', name: 'Two', terms: ['b'], enabled_sources: ['github'] });
    await s.putBrand('t1', { brand_id: 'catalyst', name: 'One again', terms: ['a'], enabled_sources: ['hackernews'] }); // update, not a duplicate
    assert.equal((await s.getBrand('t1', 'catalyst')).name, 'One again');
    assert.equal((await s.getBrand('t2', 'catalyst')).name, 'Two');
    assert.equal((await s.listBrands('t1')).length, 1);
  });

  test(`${label}: old audit entries are deleted per team; recent ones stay`, async () => {
    const s = makeStore();
    const k = userKeyOf('a@example.com');
    await s.addAudit('t1', { action: 'scan_started', actor_key: k, actor_label: '', target: 'x', detail: '' });
    await s.addAudit('t2', { action: 'scan_started', actor_key: k, actor_label: '', target: 'x', detail: '' });
    assert.equal(await s.deleteAuditBefore('t1', '2000-01-01T00:00:00.000Z'), 0); // nothing that old
    assert.equal(await s.deleteAuditBefore('t1', '2999-01-01T00:00:00.000Z'), 1);
    assert.equal((await s.listAudit('t1')).length, 0);
    assert.equal((await s.listAudit('t2')).length, 1); // other team untouched
    await assert.rejects(() => s.deleteAuditBefore('', 'x'), /tenant_required/);
  });

  test(`${label}: memberships come back in a fixed order, and old runs are deleted per team`, async () => {
    const s = makeStore();
    const k = userKeyOf('multi@example.com');
    for (const t of ['tz', 'ta', 'tm']) await s.putMembership(t, k, 'viewer');
    assert.deepEqual((await s.listMembershipsForUser(k)).map((m) => m.tenant_id), ['ta', 'tm', 'tz']);
    await s.createRun('t1', 'b', { source: 'hn', status: 'done', started_at: '2026-10-01T00:00:00.000Z' });
    await s.createRun('t1', 'b', { source: 'hn', status: 'done', started_at: '2026-12-09T00:00:00.000Z' });
    await s.createRun('t2', 'b', { source: 'hn', status: 'done', started_at: '2026-10-01T00:00:00.000Z' });
    assert.equal(await s.deleteRunsBefore('t1', '2026-11-01T00:00:00.000Z'), 1);
    assert.equal((await s.listRecentRuns('t1')).length, 1);
    assert.equal((await s.listRecentRuns('t2')).length, 1);
    await assert.rejects(() => s.deleteRunsBefore('', 'x'), /tenant_required/);
  });

  test(`${label}: audit entries are per tenant, newest first, and clean`, async () => {
    const s = makeStore();
    const k = userKeyOf('a@example.com');
    await s.addAudit('t1', { action: 'member_added', actor_key: k, actor_label: 'a***@example.com', target: 'b***@example.com', detail: 'viewer' });
    await s.addAudit('t1', { action: 'scan_started', actor_key: k, actor_label: 'a***@example.com', target: 'catalyst', detail: 'x\u0000y' });
    await s.addAudit('t2', { action: 'member_removed', actor_key: k, actor_label: '', target: '', detail: '' });
    assert.deepEqual((await s.listAudit('t1')).map((e) => e.action), ['scan_started', 'member_added']);
    assert.equal((await s.listAudit('t1'))[0].detail, 'x y');
    assert.equal((await s.listAudit('t2')).length, 1);
    assert.deepEqual(await s.listAudit('t3'), []);
    await assert.rejects(() => s.addAudit('t1', { action: 'made_up', actor_key: k }), /bad_audit_action/);
    await assert.rejects(() => s.addAudit('t1', { action: 'member_added', actor_key: 'nope' }), /bad_user_key/);
  });

  test(`${label}: tenants, brands and memberships`, async () => {
    const s = makeStore();
    const alice = userKeyOf('Alice@Example.com');
    assert.equal(userKeyOf('alice@example.com'), alice);
    await s.putTenant('t1', { name: 'Team One' });
    await s.putTenant('t1', { name: 'Team One renamed' });
    assert.equal((await s.getTenant('t1')).name, 'Team One renamed');
    assert.equal(await s.getTenant('t9'), null);
    assert.deepEqual((await s.listTenants()).map((t) => t.tenant_id), ['t1']);
    await s.putMembership('t1', alice, 'admin');
    await s.putMembership('t2', alice, 'viewer');
    await s.putMembership('t1', alice, 'viewer'); // changes the role, no duplicate
    const mine = (await s.listMembershipsForUser(alice)).sort((a, b) => (a.tenant_id < b.tenant_id ? -1 : 1));
    assert.deepEqual(mine.map((m) => [m.tenant_id, m.role]), [['t1', 'viewer'], ['t2', 'viewer']]);
    assert.deepEqual(await s.listMembershipsForUser(userKeyOf('bob@example.com')), []);
    await assert.rejects(() => s.putMembership('t1', alice, 'owner'), /bad_role/);
    // member list is per tenant, keeps the label across a role change, and removal is per tenant
    await s.putMembership('t1', alice, 'admin', 'a***@example.com');
    await s.putMembership('t1', alice, 'viewer'); // label kept
    assert.deepEqual((await s.listMembers('t1')).map((m) => [m.user_key === alice, m.role, m.label]), [[true, 'viewer', 'a***@example.com']]);
    assert.equal((await s.listMembers('t2')).length, 1);
    assert.equal(await s.removeMembership('t3', alice), false); // not a member of t3
    assert.equal(await s.removeMembership('t1', alice), true);
    assert.equal(await s.removeMembership('t1', alice), false);
    assert.deepEqual((await s.listMembers('t1')), []);
    assert.equal((await s.listMembershipsForUser(alice)).length, 1); // t2 membership untouched
    await s.putMembership('t1', alice, 'viewer');
    await assert.rejects(() => s.listMembershipsForUser('not-a-key'), /bad_user_key/);

    await s.putBrand('t1', { brand_id: 'catalyst', name: 'Catalyst', terms: ['Zoho Catalyst', ' catalyst by zoho '], enabled_sources: ['hackernews', 'github'] });
    await s.putBrand('t2', { brand_id: 'catalyst', name: 'Other tenant brand', terms: ['x'] });
    const b = await s.getBrand('t1', 'catalyst');
    assert.deepEqual([b.name, b.terms, b.enabled_sources, b.status], ['Catalyst', ['Zoho Catalyst', 'catalyst by zoho'], ['hackernews', 'github'], 'active']);
    assert.equal((await s.getBrand('t2', 'catalyst')).name, 'Other tenant brand');
    assert.equal(await s.getBrand('t3', 'catalyst'), null);
    assert.deepEqual((await s.listBrands('t1')).map((x) => x.brand_id), ['catalyst']);
    assert.deepEqual(await s.listBrands('t3'), []);
    await assert.rejects(() => s.putBrand('t1', { brand_id: 'bad id', terms: ['x'] }), /bad_brand_id/);
    await assert.rejects(() => s.putBrand('t1', { brand_id: 'ok', terms: [] }), /bad_terms/);
    await assert.rejects(() => s.putBrand('t1', { brand_id: 'ok', terms: ['x'], enabled_sources: ['Bad Source'] }), /bad_sources/);
  });
};
