'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createApp } = require('../app/router');
const { createMemoryStore } = require('../store/memory');
const { userKeyOf } = require('../store/brand');
const { loadSources } = require('../core/registry');

const sources = loadSources(path.join(__dirname, '..', 'sources'));
const item = (id, over = {}) => ({ external_id: id, url: `https://example.com/${id}`, title: `Title ${id}`, snippet: 'about cats', author: 'a', published_at: '2026-12-01T00:00:00.000Z', metrics: {}, kind: 'post', ...over });

async function boot({ fetchImpl, now, limits, openWriteLimiter } = {}) {
  const store = createMemoryStore();
  await store.putTenant('t1', { name: 'Team One' });
  await store.putTenant('t2', { name: 'Team Two' });
  await store.putMembership('t1', userKeyOf('admin@example.com'), 'admin');
  await store.putMembership('t1', userKeyOf('viewer@example.com'), 'viewer');
  await store.putMembership('t2', userKeyOf('other@example.com'), 'admin');
  await store.putBrand('t1', { brand_id: 'catalyst', name: 'Catalyst', terms: ['zoho catalyst'], enabled_sources: ['hackernews', 'youtube'] });
  await store.putBrand('t2', { brand_id: 'secret', name: 'Other', terms: ['x'] });
  await store.upsertItem('t1', 'catalyst', 'hackernews', item('1'));
  await store.upsertItem('t2', 'secret', 'hackernews', item('9', { title: 'Other tenant item' }));
  const handle = createApp({ identify: async (req) => (req.headers['x-test-user'] ? { email: req.headers['x-test-user'] } : null), openStore: () => store, sources, env: {}, fetchImpl, now, ...(limits ? { limits } : {}), ...(openWriteLimiter ? { openWriteLimiter } : {}) });
  const server = http.createServer(handle);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (p, { user, method = 'GET', headers = {}, json } = {}) => {
    const res = await fetch(base + p, { method, body: json === undefined ? undefined : JSON.stringify(json), headers: { ...(user ? { 'x-test-user': user } : {}), ...headers } });
    const text = await res.text();
    let body = text;
    try { body = JSON.parse(text); } catch { /* html or css */ }
    return { status: res.status, body, headers: res.headers };
  };
  return { call, store, close: () => new Promise((r) => server.close(r)) };
}

test('app: health and the page are public, with security headers', async () => {
  const app = await boot();
  const h = await app.call('/health');
  assert.equal(h.status, 200);
  const page = await app.call('/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal((await app.call('/../package.json')).status, 404);
  assert.equal((await app.call('/app.js')).status, 200);
  assert.equal((await app.call('/index.html')).status, 200); // the hosted sign-in returns here
  await app.close();
});

test('app: the api needs sign-in, and sign-in alone is not enough', async () => {
  const app = await boot();
  assert.equal((await app.call('/api/me')).status, 401);
  assert.equal((await app.call('/api/brands')).status, 401);
  assert.equal((await app.call('/api/me', { user: 'stranger@example.com' })).status, 403);
  assert.equal((await app.call('/api/me', { user: 'not-an-email' })).status, 401);
  const me = await app.call('/api/me', { user: 'Admin@Example.com' });
  assert.equal(me.body.signout_zaid, null);
  assert.deepEqual([me.status, me.body.tenant.name, me.body.role], [200, 'Team One', 'admin']);
  await app.close();
});

test('app: an identity check that throws counts as not signed in', async () => {
  const store = createMemoryStore();
  const handle = createApp({ identify: async () => { throw new Error('no session'); }, openStore: () => store, sources, env: {} });
  const server = http.createServer(handle);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/me`);
  assert.equal(res.status, 401);
  await new Promise((r) => server.close(r));
});

test('app: a user only sees their own tenant, and cannot pick another with ?tenant=', async () => {
  const app = await boot();
  const mine = await app.call('/api/brands', { user: 'admin@example.com' });
  assert.deepEqual(mine.body.brands.map((b) => b.brand_id), ['catalyst']);
  assert.equal((await app.call('/api/brands/secret/items', { user: 'admin@example.com' })).status, 404);
  assert.equal((await app.call('/api/brands?tenant=t2', { user: 'admin@example.com' })).status, 403);
  const theirs = await app.call('/api/brands/secret/items', { user: 'other@example.com' });
  assert.equal(theirs.body.items[0].title, 'Other tenant item');
  assert.equal((await app.call('/api/brands/catalyst/items', { user: 'other@example.com' })).status, 404);
  await app.close();
});

test('app: items are filtered, paged and validated', async () => {
  const app = await boot();
  for (let i = 2; i <= 5; i += 1) await app.store.upsertItem('t1', 'catalyst', 'hackernews', item(String(i), { published_at: `2026-12-0${i}T00:00:00.000Z` }));
  const page = await app.call('/api/brands/catalyst/items?limit=2', { user: 'viewer@example.com' });
  assert.equal(page.body.items.length, 2);
  assert.equal(page.body.next_offset, 2);
  assert.equal((await app.call('/api/brands/catalyst/items?source=nope', { user: 'viewer@example.com' })).status, 400);
  assert.equal((await app.call('/api/brands/catalyst/items?limit=1000', { user: 'viewer@example.com' })).status, 400);
  assert.equal((await app.call('/api/brands/catalyst/items?offset=-1', { user: 'viewer@example.com' })).status, 400);
  assert.equal((await app.call(`/api/brands/catalyst/items?q=${'x'.repeat(101)}`, { user: 'viewer@example.com' })).status, 400);
  assert.equal((await app.call('/api/brands/bad%20id/items', { user: 'viewer@example.com' })).status, 400);
  await app.close();
});

test('app: sources list exposes terms and readiness, not keys or env names', async () => {
  const app = await boot();
  const { body } = await app.call('/api/sources', { user: 'viewer@example.com' });
  const yt = body.sources.find((s) => s.id === 'youtube');
  assert.equal(yt.terms.attribution, 'Source: YouTube');
  assert.equal(yt.terms.derivedMetricsAllowed, false);
  assert.equal(yt.ready, false);
  assert.ok(!JSON.stringify(body).includes('YOUTUBE_API_KEY'));
  await app.close();
});

test('app: scanning is admin-only, needs the csrf header, and is rate limited', async () => {
  let t = 1000000;
  const fetchImpl = async () => new Response(JSON.stringify({ hits: [], nbPages: 1 }), { status: 200, headers: { 'content-type': 'application/json' } });
  const app = await boot({ fetchImpl, now: () => t });
  const csrf = { 'x-requested-with': 'socialwatcher' };
  assert.equal((await app.call('/api/brands/catalyst/scan', { method: 'POST', user: 'viewer@example.com', headers: csrf })).status, 403);
  assert.equal((await app.call('/api/brands/catalyst/scan', { method: 'POST', user: 'admin@example.com' })).body.error, 'csrf_header');
  assert.equal((await app.call('/api/brands/catalyst/scan', { method: 'POST', user: 'admin@example.com', headers: { ...csrf, origin: 'https://evil.example' } })).body.error, 'csrf_origin');
  assert.equal((await app.call('/api/brands/catalyst/scan', { method: 'POST', user: 'admin@example.com', headers: { ...csrf, 'sec-fetch-site': 'cross-site' } })).body.error, 'csrf_origin');
  assert.equal((await app.call('/api/brands/catalyst/scan', { method: 'POST', user: 'admin@example.com', headers: { ...csrf, 'sec-fetch-site': 'same-site' } })).body.error, 'csrf_origin');
  assert.equal((await app.call('/api/brands/catalyst/scan', { method: 'POST' })).status, 401);
  const ok = await app.call('/api/brands/catalyst/scan', { method: 'POST', user: 'admin@example.com', headers: { ...csrf, 'sec-fetch-site': 'same-origin', origin: 'https://public.example', host: 'internal.proxy' } });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.skipped_day_limited, ['youtube']);
  assert.deepEqual(ok.body.runs.map((r) => [r.source, r.status]), [['hackernews', 'done']]);
  assert.equal((await app.call('/api/brands/catalyst/scan', { method: 'POST', user: 'admin@example.com', headers: csrf })).body.error, 'scan_too_soon');
  t += 61000;
  assert.equal((await app.call('/api/brands/catalyst/scan', { method: 'POST', user: 'admin@example.com', headers: csrf })).status, 200);
  assert.equal((await app.call('/api/brands/secret/scan', { method: 'POST', user: 'admin@example.com', headers: csrf })).status, 404);
  const runs = await app.call('/api/brands/catalyst/runs', { user: 'viewer@example.com' });
  assert.equal(runs.body.runs.length, 2);
  await app.close();
});

test('app: wrong methods and unknown paths get plain errors', async () => {
  const app = await boot();
  assert.equal((await app.call('/api/brands', { method: 'POST', user: 'admin@example.com' })).status, 403); // creating a brand needs the csrf header
  assert.equal((await app.call('/api/brands', { method: 'DELETE', user: 'admin@example.com' })).status, 404);
  assert.equal((await app.call('/api/brands/catalyst/items', { method: 'POST', user: 'admin@example.com' })).status, 405);
  assert.equal((await app.call('/nope')).status, 404);
  assert.equal((await app.call('/', { method: 'POST' })).status, 405);
  await app.close();
});

test('web page: no unsafe ways to put text in the page, and every script is local', () => {
  const dir = path.join(__dirname, '..', 'app', 'web');
  const js = fs.readFileSync(path.join(dir, 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  for (const bad of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function']) assert.ok(!js.includes(bad), `app.js must not use ${bad}`);
  assert.ok(!/<script(?![^>]*\bsrc=)/i.test(html), 'no inline scripts');
  assert.ok(!/https?:\/\//i.test(html.replace(/<html[^>]*>/, '')), 'no outside resources in the page');
});

test('members: only admins manage them, only inside their own tenant, and the last admin stays', async () => {
  const app = await boot();
  const csrf = { 'x-requested-with': 'socialwatcher', 'sec-fetch-site': 'same-origin' };
  const A = 'admin@example.com';
  const add = (json, user = A, headers = csrf) => app.call('/api/members', { user, method: 'POST', headers, json });
  // viewers and strangers are refused, reading and writing
  assert.equal((await app.call('/api/members', { user: 'viewer@example.com' })).status, 403);
  assert.equal((await add({ email: 'x@example.com', role: 'viewer' }, 'viewer@example.com')).status, 403);
  assert.equal((await app.call('/api/members')).status, 401);
  // the list shows labels, never addresses or the other tenant's people
  const list = await app.call('/api/members', { user: A });
  assert.deepEqual(list.body.members.map((m) => [m.role, m.you]).sort(), [['admin', true], ['viewer', false]]);
  assert.ok(!JSON.stringify(list.body).includes('@example.com') || JSON.stringify(list.body).includes('***@example.com'));
  assert.ok(!JSON.stringify(list.body).includes('other@'));
  // CSRF checks
  assert.equal((await add({ email: 'new@example.com', role: 'viewer' }, A, {})).body.error, 'csrf_header');
  assert.equal((await add({ email: 'new@example.com', role: 'viewer' }, A, { ...csrf, 'sec-fetch-site': 'cross-site' })).body.error, 'csrf_origin');
  // validation
  assert.equal((await add({ email: 'not an email', role: 'viewer' })).body.error, 'bad_email');
  assert.equal((await add({ email: 'a@b.co, c@d.co', role: 'viewer' })).body.error, 'bad_email');
  assert.equal((await add({ email: 'new@example.com', role: 'owner' })).body.error, 'bad_role');
  assert.equal((await add({ email: A, role: 'viewer' })).body.error, 'not_yourself');
  // add, then the new person can sign in to this tenant and nothing else
  const added = await add({ email: 'New@Example.com', role: 'viewer' });
  assert.equal(added.status, 200);
  assert.equal(added.body.label, 'n***@example.com');
  const me = await app.call('/api/me', { user: 'new@example.com' });
  assert.equal(me.status, 200);
  assert.equal(me.body.tenant.id, 't1');
  assert.equal((await app.call('/api/brands/secret/items', { user: 'new@example.com' })).status, 404);
  // role change keeps one record and the label
  assert.equal((await add({ email: 'new@example.com', role: 'admin' })).status, 200);
  assert.equal((await app.call('/api/members', { user: A })).body.members.length, 3);
  // removing: not yourself, not someone in another tenant, not the last admin
  const id = (await app.call('/api/members', { user: A })).body.members.find((m) => m.you).id;
  const del = (key, user = A, headers = csrf) => app.call(`/api/members/${key}`, { user, method: 'DELETE', headers });
  assert.equal((await del(id)).body.error, 'not_yourself');
  const otherKey = userKeyOf('other@example.com');
  assert.equal((await del(otherKey)).status, 404);
  assert.equal((await app.call('/api/me', { user: 'other@example.com' })).status, 200); // still a member of t2
  assert.equal((await del('zzzz')).status, 404);
  assert.equal((await del(userKeyOf('new@example.com'), A, {})).body.error, 'csrf_header');
  assert.equal((await del(userKeyOf('new@example.com'))).status, 200);
  assert.equal((await app.call('/api/me', { user: 'new@example.com' })).status, 403);
  // the last admin cannot be demoted or removed by another admin either
  await add({ email: 'second@example.com', role: 'admin' });
  assert.equal((await add({ email: 'second@example.com', role: 'viewer' }, 'second@example.com')).body.error, 'not_yourself');
  assert.equal((await del(userKeyOf('second@example.com'))).status, 200);
  await app.store.putMembership('t1', userKeyOf('lone@example.com'), 'admin');
  await app.store.removeMembership('t1', userKeyOf(A));
  assert.equal((await del(userKeyOf('viewer@example.com'), 'lone@example.com')).status, 200);
  assert.equal((await add({ email: 'lone@example.com', role: 'viewer' }, 'lone@example.com')).body.error, 'not_yourself');
  await app.close();
});

test('audit: admin actions are recorded before they happen, per tenant, without addresses', async () => {
  const app = await boot({ fetchImpl: async () => new Response('{"hits":[]}', { status: 200, headers: { 'content-type': 'application/json' } }) });
  const csrf = { 'x-requested-with': 'socialwatcher', 'sec-fetch-site': 'same-origin' };
  const A = 'admin@example.com';
  assert.equal((await app.call('/api/audit', { user: 'viewer@example.com' })).status, 403);
  assert.equal((await app.call('/api/audit')).status, 401);
  assert.equal((await app.call('/api/audit', { user: A, method: 'POST', headers: csrf })).status, 405);
  await app.call('/api/members', { user: A, method: 'POST', headers: csrf, json: { email: 'Fresh@Example.com', role: 'viewer' } });
  await app.call('/api/members', { user: A, method: 'POST', headers: csrf, json: { email: 'fresh@example.com', role: 'admin' } });
  await app.call(`/api/members/${userKeyOf('fresh@example.com')}`, { user: A, method: 'DELETE', headers: csrf });
  await app.call('/api/members', { user: A, method: 'POST', headers: {}, json: { email: 'blocked@example.com', role: 'viewer' } }); // refused: leaves no entry
  await app.call('/api/brands/catalyst/scan', { user: A, method: 'POST', headers: csrf });
  const entries = (await app.call('/api/audit', { user: A })).body.entries;
  assert.deepEqual(entries.map((e) => [e.action, e.target]), [['scan_started', 'catalyst'], ['member_removed', 'f***@example.com'], ['member_changed', 'f***@example.com'], ['member_added', 'f***@example.com']]);
  assert.equal(entries[0].actor_label, 'a***@example.com');
  assert.equal(entries[2].detail, 'viewer to admin');
  assert.ok(!JSON.stringify(entries).includes('fresh@') && !JSON.stringify(entries).includes('admin@'));
  // another tenant sees none of it
  assert.deepEqual((await app.call('/api/audit', { user: 'other@example.com' })).body.entries, []);
  await app.close();
});

test('audit: if the record cannot be saved, the action does not happen', async () => {
  const store = createMemoryStore();
  await store.putTenant('t1', { name: 'T' });
  await store.putMembership('t1', userKeyOf('admin@example.com'), 'admin');
  store.addAudit = async () => { throw new Error('disk_full'); };
  const handle = createApp({ identify: async () => ({ email: 'admin@example.com' }), openStore: () => store, sources, env: {} });
  const server = http.createServer(handle);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/members`, { method: 'POST', headers: { 'x-requested-with': 'socialwatcher', 'sec-fetch-site': 'same-origin' }, body: JSON.stringify({ email: 'new@example.com', role: 'viewer' }) });
  assert.equal(res.status, 500);
  assert.equal((await store.listMembers('t1')).length, 1);
  await new Promise((r) => server.close(r));
});

const LOW = { ipPerMinute: 1000, readPerMinute: 4, searchCost: 3, writePerHour: 2 };
const csrfH = { 'x-requested-with': 'socialwatcher', 'sec-fetch-site': 'same-origin' };

test('rate limit: reads over the per-user limit get 429 with Retry-After, per user, and a new minute resets', async () => {
  let t = Date.parse('2026-12-10T10:00:00Z');
  const app = await boot({ now: () => t, limits: LOW });
  for (let i = 0; i < 4; i++) assert.equal((await app.call('/api/me', { user: 'admin@example.com' })).status, 200);
  const over = await app.call('/api/me', { user: 'admin@example.com' });
  assert.equal(over.status, 429);
  assert.equal(over.body.error, 'rate_limited');
  assert.ok(Number(over.headers.get('retry-after')) >= 1);
  assert.equal((await app.call('/api/me', { user: 'viewer@example.com' })).status, 200); // another user is not affected
  t += 61000;
  assert.equal((await app.call('/api/me', { user: 'admin@example.com' })).status, 200);
  await app.close();
});

test('rate limit: a text search costs more than a plain read', async () => {
  const app = await boot({ now: () => 1, limits: LOW });
  assert.equal((await app.call('/api/brands/catalyst/items?q=cats', { user: 'admin@example.com' })).status, 200); // cost 3
  assert.equal((await app.call('/api/brands/catalyst/items?q=cats', { user: 'admin@example.com' })).status, 429); // 3 + 3 > 4
  await app.close();
});

test('rate limit: unsigned requests are limited per address before any identity work, and the caller cannot pick its address', async () => {
  const app = await boot({ now: () => 1, limits: { ...LOW, ipPerMinute: 3 } });
  const h = (a) => ({ 'x-forwarded-for': a });
  for (let i = 0; i < 3; i++) assert.equal((await app.call('/api/me', { headers: h('9.9.9.9') })).status, 401);
  assert.equal((await app.call('/api/me', { headers: h('9.9.9.9') })).status, 429);
  // a forged first entry does not buy a fresh allowance: only the last entry (added by the proxy) counts
  assert.equal((await app.call('/api/me', { headers: h('1.1.1.1, 9.9.9.9') })).status, 429);
  assert.equal((await app.call('/api/me', { headers: h('8.8.8.8') })).status, 401);
  assert.equal((await app.call('/health')).status, 200); // health and the page are never limited
  // members are not affected by the unsigned flood, even from the same address
  assert.equal((await app.call('/api/me', { user: 'admin@example.com', headers: h('9.9.9.9') })).status, 200);
  await app.close();
});

test('rate limit: writes are counted in the database limiter, per user, and survive a new app instance', async () => {
  const rows = [];
  const fakeDb = {
    find: async (_t, q) => rows.filter((r) => r.bucket === q.where.bucket).slice(0, 1),
    insert: async (_t, r) => { rows.push({ ROWID: String(rows.length + 1), ...r }); },
    update: async (_t, r) => { Object.assign(rows.find((x) => x.ROWID === r.ROWID), r); },
  };
  const { createDurableLimiter } = require('../store/durable-limit');
  const mk = () => boot({ now: () => 5000, limits: LOW, openWriteLimiter: () => createDurableLimiter({ db: fakeDb, now: () => 5000 }) });
  const post = (app, email) => app.call('/api/members', { user: 'admin@example.com', method: 'POST', headers: csrfH, json: { email, role: 'viewer' } });
  const first = await mk();
  assert.equal((await post(first, 'a1@example.com')).status, 200);
  assert.equal((await post(first, 'a2@example.com')).status, 200);
  const third = await post(first, 'a3@example.com');
  assert.equal(third.status, 429);
  assert.ok(Number(third.headers.get('retry-after')) >= 1);
  await first.close();
  const second = await mk(); // fresh process, same table: still limited
  assert.equal((await post(second, 'a4@example.com')).status, 429);
  assert.equal((await second.call('/api/members', { user: 'other@example.com', method: 'POST', headers: csrfH, json: { email: 'o1@example.com', role: 'viewer' } })).status, 200); // other user unaffected
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => /^w:[a-f0-9]{64}:\d+$/.test(r.bucket))); // no address in the key
  await second.close();
});

test('rate limit: if writes cannot be counted, the write is refused', async () => {
  const app = await boot({ now: () => 1, openWriteLimiter: () => ({ check: async () => { throw new Error('db_down'); } }) });
  const res = await app.call('/api/members', { user: 'admin@example.com', method: 'POST', headers: csrfH, json: { email: 'z@example.com', role: 'viewer' } });
  assert.equal(res.status, 500);
  assert.equal((await app.store.listMembers('t1')).length, 2);
  await app.close();
});

test('health: admins see per-source state; viewers, signed-out and other methods are refused; no key values leak', async () => {
  const app = await boot({ fetchImpl: async () => new Response('{"hits":[]}', { status: 200, headers: { 'content-type': 'application/json' } }) });
  assert.equal((await app.call('/api/health/sources')).status, 401);
  assert.equal((await app.call('/api/health/sources', { user: 'viewer@example.com' })).status, 403);
  assert.equal((await app.call('/api/health/sources', { user: 'admin@example.com', method: 'POST', headers: csrfH })).status, 405);
  const before = (await app.call('/api/health/sources', { user: 'admin@example.com' })).body.sources;
  assert.ok(before.length >= 3);
  assert.ok(before.every((x) => x.id && x.state && x.limits && 'paused_until' in x));
  const yt = before.find((x) => x.id === 'youtube');
  assert.equal(yt.state, 'needs_key');
  assert.deepEqual(yt.missing, ['YOUTUBE_API_KEY']);
  await app.call('/api/brands/catalyst/scan', { user: 'admin@example.com', method: 'POST', headers: csrfH });
  const after = (await app.call('/api/health/sources', { user: 'admin@example.com' })).body.sources;
  assert.equal(after.find((x) => x.id === 'hackernews').state, 'ok');
  assert.ok(after.find((x) => x.id === 'hackernews').last_run_at);
  assert.deepEqual((await app.call('/api/health/sources', { user: 'other@example.com' })).body.sources.find((x) => x.id === 'hackernews').last_run_at, null); // other team sees none of it
  await app.close();
});

test('runs: viewers only see short error codes, never provider text', async () => {
  const app = await boot();
  await app.store.createRun('t1', 'catalyst', { source: 'hackernews', term: 'x', status: 'failed', error: 'http_500: https://api.example.com/x?key=SECRET', started_at: '2026-12-10T10:00:00.000Z' });
  await app.store.createRun('t1', 'catalyst', { source: 'hackernews', term: 'y', status: 'paused', error: 'rate_limited', started_at: '2026-12-10T10:00:01.000Z' });
  const runs = (await app.call('/api/brands/catalyst/runs', { user: 'viewer@example.com' })).body.runs;
  assert.deepEqual(runs.map((r) => r.error), ['rate_limited', 'error']);
  assert.ok(!JSON.stringify(runs).includes('SECRET'));
  await app.close();
});

test('rate limit: a signed-out visitor who hits the address limit still gets the sign-in link in the page script', async () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'app', 'web', 'app.js'), 'utf8');
  assert.match(js, /msg === 'rate_limited' && !state\.me/);
});

test('brand edit: admins change search and ignore words; viewers, other teams and cross-site requests cannot', async () => {
  const app = await boot();
  const csrf = { 'x-requested-with': 'socialwatcher', 'sec-fetch-site': 'same-origin' };
  const json = { terms: ['zoho catalyst', 'catalyst serverless'], exclude_terms: ['jobs', 'Hiring'] };
  assert.equal((await app.call('/api/brands/catalyst', { method: 'PUT', json })).status, 401);
  assert.equal((await app.call('/api/brands/catalyst', { user: 'viewer@example.com', method: 'PUT', headers: csrf, json })).status, 403);
  assert.equal((await app.call('/api/brands/catalyst', { user: 'admin@example.com', method: 'PUT', json })).status, 403); // no csrf header
  assert.equal((await app.call('/api/brands/catalyst', { user: 'admin@example.com', method: 'PUT', headers: { ...csrf, 'sec-fetch-site': 'cross-site' }, json })).status, 403);
  assert.equal((await app.call('/api/brands/secret', { user: 'admin@example.com', method: 'PUT', headers: csrf, json })).status, 404); // another team's brand
  assert.equal((await app.call('/api/brands/catalyst', { user: 'admin@example.com', method: 'PUT', headers: csrf, json: { terms: [], exclude_terms: [] } })).body.error, 'bad_terms');
  assert.equal((await app.call('/api/brands/catalyst', { user: 'admin@example.com', method: 'PUT', headers: csrf, json: { terms: ['a'], exclude_terms: ['A'] } })).body.error, 'exclude_matches_term');
  assert.equal((await app.call('/api/brands/catalyst', { user: 'admin@example.com', method: 'DELETE', headers: csrf })).status, 405);
  const ok = await app.call('/api/brands/catalyst', { user: 'admin@example.com', method: 'PUT', headers: csrf, json });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.exclude_terms, ['jobs', 'Hiring']);
  const brands = (await app.call('/api/brands', { user: 'viewer@example.com' })).body.brands;
  assert.deepEqual(brands[0].exclude_terms, ['jobs', 'Hiring']);
  assert.deepEqual(brands[0].enabled_sources, ['hackernews', 'youtube']); // untouched
  const log = (await app.call('/api/audit', { user: 'admin@example.com' })).body.entries;
  assert.equal(log[0].action, 'brand_changed');
  assert.ok(!JSON.stringify(log).includes('admin@example.com')); // masked, never the full address
  await app.close();
});

test('export: admins only, follows the source and search filters, is audited, and neutralises formulas', async () => {
  const app = await boot({ limits: { ipPerMinute: 300, readPerMinute: 1000, searchCost: 5, exportCost: 20, writePerHour: 100 } });
  await app.store.upsertItem('t1', 'catalyst', 'hackernews', item('2', { title: '=HYPERLINK("http://x","y")', snippet: 'a, "quoted" line' }));
  await app.store.upsertItem('t1', 'catalyst', 'github', item('3', { title: 'Repo three' }));
  assert.equal((await app.call('/api/brands/catalyst/export.csv')).status, 401);
  assert.equal((await app.call('/api/brands/catalyst/export.csv', { user: 'viewer@example.com' })).status, 403);
  assert.equal((await app.call('/api/brands/secret/export.csv', { user: 'admin@example.com' })).status, 404);
  assert.equal((await app.call('/api/brands/catalyst/export.csv', { user: 'admin@example.com', method: 'POST', headers: { 'x-requested-with': 'socialwatcher', 'sec-fetch-site': 'same-origin' } })).status, 405);
  assert.equal((await app.call('/api/brands/catalyst/export.csv?source=nope', { user: 'admin@example.com' })).body.error, 'bad_source');
  const all = await app.call('/api/brands/catalyst/export.csv', { user: 'admin@example.com' });
  assert.equal(all.status, 200);
  assert.match(all.headers.get('content-type'), /^text\/csv/);
  assert.match(all.headers.get('content-disposition'), /^attachment; filename="catalyst-\d{4}-\d{2}-\d{2}\.csv"$/);
  assert.equal(all.headers.get('cache-control'), 'no-store');
  assert.ok(all.body.includes(`"'=HYPERLINK(""http://x"",""y"")"`));
  assert.ok(all.body.includes('Repo three') && all.body.includes('Title 1'));
  assert.ok(!all.body.includes('Other tenant item')); // other team's data never appears
  const onlyGithub = await app.call('/api/brands/catalyst/export.csv?source=github', { user: 'admin@example.com' });
  assert.ok(onlyGithub.body.includes('Repo three') && !onlyGithub.body.includes('Title 1'));
  const searched = await app.call('/api/brands/catalyst/export.csv?q=quoted', { user: 'admin@example.com' });
  assert.ok(searched.body.includes('HYPERLINK') && !searched.body.includes('Repo three'));
  const log = (await app.call('/api/audit', { user: 'admin@example.com' })).body.entries;
  assert.equal(log.filter((e) => e.action === 'export_downloaded').length, 3); // the three allowed downloads above; refused ones leave no entry
  await app.close();
});

test('export: counts as a heavy read against the per-user limit', async () => {
  const app = await boot({ limits: { ipPerMinute: 300, readPerMinute: 45, searchCost: 5, exportCost: 20, writePerHour: 100 } });
  assert.equal((await app.call('/api/brands/catalyst/export.csv', { user: 'admin@example.com' })).status, 200);
  assert.equal((await app.call('/api/brands/catalyst/export.csv', { user: 'admin@example.com' })).status, 200);
  assert.equal((await app.call('/api/brands/catalyst/export.csv', { user: 'admin@example.com' })).status, 429);
  await app.close();
});

test('page: has the edit form and export link, and shows them to admins only', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'app', 'web', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app', 'web', 'app.js'), 'utf8');
  for (const id of ['edit-brand', 'export', 'brand-form', 'brand-terms', 'brand-exclude']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(js, /\$\('export'\)\.hidden = state\.me\.role !== 'admin'/);
  assert.match(js, /\$\('edit-brand'\)\.hidden = state\.me\.role !== 'admin'/);
});

test('brand create: admins add a brand with sources they pick; limits, duplicates and bad input are refused; other teams are untouched', async () => {
  const app = await boot();
  const csrf = { 'x-requested-with': 'socialwatcher', 'sec-fetch-site': 'same-origin' };
  const good = { brand_id: 'second', name: 'Second brand', terms: ['alpha', 'beta'], exclude_terms: ['jobs'], enabled_sources: ['hackernews'] };
  const post = (json, user = 'admin@example.com', headers = csrf) => app.call('/api/brands', { user, method: 'POST', headers, json });
  assert.equal((await app.call('/api/brands', { method: 'POST', json: good })).status, 401);
  assert.equal((await post(good, 'viewer@example.com')).status, 403);
  assert.equal((await post(good, 'admin@example.com', {})).status, 403); // no csrf header
  assert.equal((await post({ ...good, brand_id: 'bad id!' })).body.error, 'bad_brand');
  assert.equal((await post({ ...good, name: '  ' })).body.error, 'bad_name');
  assert.equal((await post({ ...good, enabled_sources: [] })).body.error, 'bad_sources');
  assert.equal((await post({ ...good, enabled_sources: ['nosuch'] })).body.error, 'bad_sources');
  assert.equal((await post({ ...good, terms: [] })).body.error, 'bad_terms');
  assert.equal((await post({ ...good, exclude_terms: ['ALPHA'] })).body.error, 'exclude_matches_term');
  assert.equal((await post({ ...good, brand_id: 'catalyst' })).body.error, 'brand_exists');
  const ok = await post(good);
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.body.brand_id, ok.body.status, ok.body.enabled_sources, ok.body.exclude_terms], ['second', 'active', ['hackernews'], ['jobs']]);
  assert.equal((await app.call('/api/brands', { user: 'other@example.com' })).body.brands.length, 1); // team two still has only its own
  for (let i = 0; i < 8; i += 1) assert.equal((await post({ ...good, brand_id: `extra${i}`, name: `Extra ${i}` })).status, 200);
  assert.equal((await post({ ...good, brand_id: 'one-too-many', name: 'Too many' })).body.error, 'brand_limit'); // 10 per team
  const log = (await app.call('/api/audit', { user: 'admin@example.com' })).body.entries;
  assert.ok(log.some((e) => e.action === 'brand_added' && e.target === 'second'));
  await app.close();
});

test('brand edit: name, sources and pause change only what was sent; a paused brand cannot be scanned but can be read', async () => {
  const app = await boot();
  const csrf = { 'x-requested-with': 'socialwatcher', 'sec-fetch-site': 'same-origin' };
  const put = (json, user = 'admin@example.com') => app.call('/api/brands/catalyst', { user, method: 'PUT', headers: csrf, json });
  assert.equal((await put({})).body.error, 'nothing_to_change');
  assert.equal((await put({ name: '' })).body.error, 'bad_name');
  assert.equal((await put({ enabled_sources: [] })).body.error, 'bad_sources');
  assert.equal((await put({ enabled_sources: ['nosuch'] })).body.error, 'bad_sources');
  assert.equal((await put({ status: 'deleted' })).body.error, 'bad_status');
  const renamed = await put({ name: 'Catalyst renamed', enabled_sources: ['hackernews'] });
  assert.deepEqual([renamed.body.name, renamed.body.enabled_sources, renamed.body.terms], ['Catalyst renamed', ['hackernews'], ['zoho catalyst']]);
  const paused = await put({ status: 'paused' });
  assert.equal(paused.body.status, 'paused');
  assert.equal((await app.call('/api/brands/catalyst/scan', { user: 'admin@example.com', method: 'POST', headers: csrf })).body.error, 'brand_paused');
  assert.equal((await app.call('/api/brands/catalyst/items', { user: 'viewer@example.com' })).status, 200);
  assert.equal((await put({ status: 'active' })).body.status, 'active');
  await app.close();
});

test('page: has a new-brand button, a source picker in the form, a pause option and a favicon', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'app', 'web', 'index.html'), 'utf8');
  for (const id of ['new-brand', 'bf-name', 'bf-sources', 'bf-paused']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /rel="icon"/);
});

test('favicon: served as a file with the right type', async () => {
  const app = await boot();
  const r = await app.call('/favicon.svg');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^image\/svg\+xml/);
  await app.close();
});

test('stats: any member can read their own brand chart data; other teams, bad ranges and wrong methods are refused', async () => {
  const app = await boot({ now: () => Date.parse('2026-12-14T12:00:00Z') });
  await app.store.upsertItem('t1', 'catalyst', 'github', item('5', { published_at: '2026-12-14T08:00:00Z' }));
  assert.equal((await app.call('/api/brands/catalyst/stats')).status, 401);
  assert.equal((await app.call('/api/brands/secret/stats', { user: 'admin@example.com' })).status, 404); // another team's brand
  assert.equal((await app.call('/api/brands/catalyst/stats?days=5', { user: 'admin@example.com' })).body.error, 'bad_range');
  assert.equal((await app.call('/api/brands/catalyst/stats', { user: 'admin@example.com', method: 'POST', headers: { 'x-requested-with': 'socialwatcher', 'sec-fetch-site': 'same-origin' } })).status, 405);
  const v = await app.call('/api/brands/catalyst/stats?days=7', { user: 'viewer@example.com' }); // viewers see the same items, so the same chart
  assert.equal(v.status, 200);
  assert.equal(v.body.days.length, 7);
  assert.equal(v.body.range_days, 7);
  assert.ok(v.body.total >= 1 && v.body.by_source.github === 1);
  assert.ok(!JSON.stringify(v.body).includes('Other tenant item'));
  assert.equal((await app.call('/api/brands/catalyst/stats', { user: 'admin@example.com' })).body.range_days, 30); // default range
  await app.close();
});

test('stats: results are cached for a few minutes, refreshed after a scan, and cost extra against the rate limit', async () => {
  let t = Date.parse('2026-12-14T12:00:00Z');
  const app = await boot({ now: () => t, limits: { ipPerMinute: 300, readPerMinute: 25, searchCost: 5, exportCost: 20, statsCost: 10, writePerHour: 100 } });
  const first = await app.call('/api/brands/catalyst/stats?days=7', { user: 'admin@example.com' });
  assert.equal(first.status, 200);
  await app.store.upsertItem('t1', 'catalyst', 'github', item('6', { published_at: '2026-12-14T09:00:00Z' }));
  const second = await app.call('/api/brands/catalyst/stats?days=7', { user: 'admin@example.com' });
  assert.equal(second.body.total, first.body.total); // served from the cache
  assert.equal((await app.call('/api/brands/catalyst/stats?days=7', { user: 'admin@example.com' })).status, 429); // 3 x 10 > 25
  t += 301000; // cache expired and the minute window moved on
  const later = await app.call('/api/brands/catalyst/stats?days=7', { user: 'admin@example.com' });
  assert.equal(later.body.total, first.body.total + 1);
  await app.close();
});

test('page: has the chart, built only with safe DOM calls', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'app', 'web', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app', 'web', 'app.js'), 'utf8');
  for (const id of ['chart', 'chart-body', 'chart-legend', 'range']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(js, /createElementNS/);
  assert.ok(!/setAttribute\('style'|\.style\./.test(js), 'the page policy forbids inline styles');
});

test('saved filters: everyone in the team can read and use them; only admins save or delete; teams and brands stay apart', async () => {
  const app = await boot();
  const csrf = { 'x-requested-with': 'socialwatcher', 'sec-fetch-site': 'same-origin' };
  const A = 'admin@example.com'; const V = 'viewer@example.com';
  const save = (json, user = A, headers = csrf) => app.call('/api/brands/catalyst/filters', { user, method: 'POST', headers, json });
  assert.equal((await app.call('/api/brands/catalyst/filters')).status, 401);
  assert.deepEqual((await app.call('/api/brands/catalyst/filters', { user: V })).body, { filters: [], limit: 20 });
  assert.equal((await save({ name: 'GitHub only', source: 'github' }, V)).status, 403);
  assert.equal((await save({ name: 'GitHub only', source: 'github' }, A, {})).status, 403); // no csrf header
  assert.equal((await save({ name: '', source: 'github' })).body.error, 'bad_name');
  assert.equal((await save({ name: 'x'.repeat(61), source: 'github' })).body.error, 'bad_name');
  assert.equal((await save({ name: 'Nothing' })).body.error, 'empty_filter');
  assert.equal((await save({ name: 'Bad source', source: 'nosuch' })).body.error, 'bad_source');
  assert.equal((await save({ name: 'Long', q: 'q'.repeat(101) })).body.error, 'bad_query');
  const one = await save({ name: 'GitHub only', source: 'github' });
  assert.equal(one.status, 200);
  assert.match(one.body.filter_id, /^[a-f0-9]{10}$/);
  const two = await save({ name: 'Outages', source: '', q: 'outage' });
  assert.equal(two.body.q, 'outage');
  const seen = (await app.call('/api/brands/catalyst/filters', { user: V })).body.filters;
  assert.deepEqual(seen.map((f) => f.name), ['GitHub only', 'Outages']);
  assert.ok(!JSON.stringify(seen).includes('created_by'));
  assert.equal((await app.call('/api/brands/secret/filters', { user: A })).status, 404); // brand of another team
  assert.deepEqual((await app.call('/api/brands/secret/filters', { user: 'other@example.com' })).body.filters, []);
  // delete
  const del = (id, user = A, headers = csrf) => app.call(`/api/brands/catalyst/filters/${id}`, { user, method: 'DELETE', headers });
  assert.equal((await del(one.body.filter_id, V)).status, 403);
  assert.equal((await del(one.body.filter_id, A, {})).status, 403);
  assert.equal((await del('0123456789')).status, 404);
  assert.equal((await app.call(`/api/brands/catalyst/items/${one.body.filter_id}`, { user: A })).status, 404); // an id only belongs on /filters
  assert.equal((await del(one.body.filter_id)).status, 200);
  assert.deepEqual((await app.call('/api/brands/catalyst/filters', { user: V })).body.filters.map((f) => f.name), ['Outages']);
  const log = (await app.call('/api/audit', { user: A })).body.entries.map((e) => e.action);
  assert.ok(log.includes('filter_saved') && log.includes('filter_deleted'));
  // limit of 20 per brand
  for (let i = 0; i < 19; i += 1) assert.equal((await save({ name: `F${i}`, q: `word${i}` })).status, 200);
  assert.equal((await save({ name: 'One too many', q: 'zzz' })).body.error, 'filter_limit');
  await app.close();
});

test('page: has the saved-views bar, which applies a view through the same tab and search code and shows delete only to admins', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'app', 'web', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'app', 'web', 'app.js'), 'utf8');
  for (const id of ['filters', 'filter-list', 'filter-save', 'filter-form', 'filter-name']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(js, /if \(admin\) \{\s*const del/);
  assert.match(js, /\$\('filter-save'\)\.hidden = !admin/);
});
