'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadSources } = require('../core/registry');
const { makeContext } = require('../core/runner');
const { normalizeItem } = require('../core/item');
const { fixture, jsonResponse, fakeFetch } = require('../test-support/helpers');

const reg = loadSources(path.join(__dirname, '..', 'sources'));
const ctxFor = (id, env, f) => makeContext(reg.byId.get(id), env, { fetchImpl: f });
const url = (f, i = 0) => new URL(f.calls[i].url);

// ---- Hacker News

test('hackernews: builds the search URL and maps stories and comments', async () => {
  const f = fakeFetch(() => jsonResponse(fixture('hn-page.json')));
  const res = await reg.byId.get('hackernews').search({ term: 'zoho catalyst', since: '2026-12-01T00:00:00Z', cursor: null, limit: 50 }, ctxFor('hackernews', {}, f));
  const u = url(f);
  assert.equal(u.hostname, 'hn.algolia.com');
  assert.equal(u.searchParams.get('query'), '"zoho catalyst"');
  assert.equal(u.searchParams.get('tags'), '(story,comment)');
  assert.equal(u.searchParams.get('page'), '0');
  assert.equal(u.searchParams.get('numericFilters'), `created_at_i>${Date.parse('2026-12-01T00:00:00Z') / 1000}`);
  assert.equal(res.next, 1);
  const [story, comment] = res.items.map(normalizeItem);
  assert.equal(story.url, 'https://news.ycombinator.com/item?id=111');
  assert.equal(story.link, 'https://example.org/post');
  assert.deepEqual([story.kind, story.metrics], ['post', { score: 42, comments: 7 }]);
  assert.equal(comment.kind, 'comment');
  assert.equal(comment.snippet, 'Catalyst functions are neat & fast');
  assert.equal(comment.title, 'Comment on: Show HN: Building a watcher on Zoho Catalyst');
  assert.deepEqual(comment.metrics, {}); // null points are dropped, never invented
  assert.equal(comment.author_url, 'https://news.ycombinator.com/user?id=bob');
});

test('hackernews: the last page ends the cursor, and a bad cursor starts at page 0', async () => {
  const f = fakeFetch(() => jsonResponse(fixture('hn-page.json')));
  const src = reg.byId.get('hackernews');
  assert.equal((await src.search({ term: 'x', cursor: 1 }, ctxFor('hackernews', {}, f))).next, null);
  await src.search({ term: 'x', cursor: 'garbage' }, ctxFor('hackernews', {}, f));
  assert.equal(url(f, 1).searchParams.get('page'), '0');
});

// ---- GitHub

test('github: quotes the term, limits to public, and only sends a token when given one', async () => {
  const f = fakeFetch(() => jsonResponse(fixture('github-issues.json')));
  const src = reg.byId.get('github');
  const res = await src.search({ term: 'zoho "catalyst"', since: '2026-12-01T10:00:00Z', cursor: null, limit: 50 }, ctxFor('github', {}, f));
  const u = url(f);
  assert.equal(u.hostname, 'api.github.com');
  assert.equal(u.searchParams.get('q'), '"zoho catalyst" is:public created:>=2026-12-01');
  assert.equal(u.searchParams.get('per_page'), '50');
  assert.equal(f.calls[0].init.headers.Authorization, undefined);
  assert.equal(res.next, 2); // 120 results, 50 per page
  const items = res.items.map(normalizeItem);
  assert.deepEqual(items.map((i) => [i.external_id, i.kind]), [['9001', 'issue'], ['9002', 'issue']]);
  assert.equal(items[1].snippet, '');
  assert.equal(items[0].author_url, 'https://github.com/carol');

  await src.search({ term: 'x' }, ctxFor('github', { GITHUB_TOKEN: 'tkn' }, f));
  assert.equal(f.calls[1].init.headers.Authorization, 'Bearer tkn');
  assert.ok(!f.calls[1].url.includes('tkn'));
});

test('github: stops after the last page and at the 1000-result ceiling', async () => {
  const page = (total) => fakeFetch(() => jsonResponse({ ...fixture('github-issues.json'), total_count: total }));
  const src = reg.byId.get('github');
  assert.equal((await src.search({ term: 'x', cursor: 2, limit: 50 }, ctxFor('github', {}, page(100)))).next, null);
  assert.equal((await src.search({ term: 'x', cursor: 19, limit: 50 }, ctxFor('github', {}, page(5000)))).next, 20);
  assert.equal((await src.search({ term: 'x', cursor: 20, limit: 50 }, ctxFor('github', {}, page(5000)))).next, null);
});

test('github: an exhausted search limit becomes a pause with the reset time', async () => {
  const now = Date.parse('2026-12-10T10:00:00Z');
  const f = fakeFetch(() => new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(now / 1000 + 45) } }));
  const ctx = makeContext(reg.byId.get('github'), {}, { fetchImpl: f, now: () => now });
  await assert.rejects(() => reg.byId.get('github').search({ term: 'x' }, ctx), { code: 'RATE_LIMITED', retryAfterMs: 45000 });
});

// ---- YouTube

test('youtube: not ready without a key, key goes in a header and never in the URL', async () => {
  const src = reg.byId.get('youtube');
  assert.deepEqual(src.ready({}), { ok: false, missing: ['YOUTUBE_API_KEY'] });
  assert.equal(src.ready({ YOUTUBE_API_KEY: 'k' }).ok, true);
  const f = fakeFetch(() => jsonResponse(fixture('youtube-search.json')));
  const res = await src.search({ term: 'zoho catalyst', since: '2026-12-01T00:00:00Z', cursor: 'PAGE2', limit: 100 }, ctxFor('youtube', { YOUTUBE_API_KEY: 'secret-key-value' }, f));
  const u = url(f);
  assert.equal(u.hostname, 'www.googleapis.com');
  assert.equal(u.searchParams.get('type'), 'video');
  assert.equal(u.searchParams.get('maxResults'), '50');
  assert.equal(u.searchParams.get('pageToken'), 'PAGE2');
  assert.equal(u.searchParams.get('publishedAfter'), '2026-12-01T00:00:00.000Z');
  assert.equal(f.calls[0].init.headers['x-goog-api-key'], 'secret-key-value');
  assert.ok(!f.calls[0].url.includes('secret-key-value'));
  assert.equal(res.next, 'CAUQAA');
});

test('youtube: keeps videos only, decodes text, stores no statistics', async () => {
  const f = fakeFetch(() => jsonResponse(fixture('youtube-search.json')));
  const res = await reg.byId.get('youtube').search({ term: 'x' }, ctxFor('youtube', { YOUTUBE_API_KEY: 'k' }, f));
  assert.equal(res.items.length, 1);
  const v = normalizeItem(res.items[0]);
  assert.equal(v.url, 'https://www.youtube.com/watch?v=abc123XYZ_-');
  assert.equal(v.title, 'Zoho Catalyst & Slate: a quick tour');
  assert.equal(v.snippet, "We build a small app. It's fast.");
  assert.equal(v.author_url, 'https://www.youtube.com/channel/UCexample123');
  assert.deepEqual([v.kind, v.metrics], ['video', {}]);
});

test('youtube: a spent daily quota pauses until Pacific midnight, and the terms are enforced by flags', async () => {
  const now = Date.parse('2026-12-10T20:00:00Z');
  const f = fakeFetch(() => jsonResponse({ error: { code: 403, errors: [{ reason: 'quotaExceeded' }] } }, 403));
  const ctx = makeContext(reg.byId.get('youtube'), { YOUTUBE_API_KEY: 'k' }, { fetchImpl: f, now: () => now });
  await assert.rejects(() => reg.byId.get('youtube').search({ term: 'x' }, ctx), { code: 'RATE_LIMITED', retryAfterMs: 12 * 3600 * 1000 });
  const t = reg.byId.get('youtube').terms;
  assert.deepEqual([t.retentionDays, t.derivedMetricsAllowed, t.keyRequired, t.attribution], [30, false, true, 'Source: YouTube']);
});

// ---- Stack Overflow

test('stackoverflow: builds the search URL, decodes titles and maps questions; rows without id or link are skipped', async () => {
  const f = fakeFetch(() => jsonResponse(fixture('stackoverflow-search.json')));
  const res = await reg.byId.get('stackoverflow').search({ term: 'zoho catalyst', since: '2026-12-01T00:00:00Z', cursor: null, limit: 50 }, ctxFor('stackoverflow', {}, f));
  const u = url(f);
  assert.equal(u.hostname, 'api.stackexchange.com');
  assert.equal(u.pathname, '/2.3/search/advanced');
  assert.equal(u.searchParams.get('q'), '"zoho catalyst"');
  assert.equal(u.searchParams.get('site'), 'stackoverflow');
  assert.equal(u.searchParams.get('page'), '1');
  assert.equal(u.searchParams.get('fromdate'), String(Date.parse('2026-12-01T00:00:00Z') / 1000));
  assert.equal(res.items.length, 2);
  assert.equal(res.next, 2);
  const [a, b] = res.items.map(normalizeItem);
  assert.equal(a.external_id, '900001');
  assert.equal(a.title, 'Uploading a function gives a 413 error on "Zoho Catalyst"');
  assert.equal(a.snippet, 'Tags: zoho-catalyst, node.js · unanswered');
  assert.equal(a.author, 'Ana & Co');
  assert.equal(a.author_url, 'https://stackoverflow.com/users/777/ana-co');
  assert.equal(a.published_at, new Date(1765700000 * 1000).toISOString());
  assert.deepEqual(a.metrics, { score: 0, answers: 0, views: 31 });
  assert.equal(b.snippet, 'Tags: zoho-catalyst · answered');
  assert.equal(b.author_url, null);
});

test('stackoverflow: the last page ends the cursor, a bad cursor starts at page 1, and a backoff request pauses the source', async () => {
  const src = reg.byId.get('stackoverflow');
  const last = fakeFetch(() => jsonResponse({ items: [], has_more: false }));
  assert.equal((await src.search({ term: 'x', cursor: 3 }, ctxFor('stackoverflow', {}, last))).next, null);
  assert.equal(url(last).searchParams.get('page'), '3');
  const bad = fakeFetch(() => jsonResponse({ items: [], has_more: false }));
  await src.search({ term: 'x', cursor: 'garbage' }, ctxFor('stackoverflow', {}, bad));
  assert.equal(url(bad).searchParams.get('page'), '1');
  const slow = fakeFetch(() => jsonResponse({ items: [], has_more: true, backoff: 30 }));
  await assert.rejects(() => src.search({ term: 'x' }, ctxFor('stackoverflow', {}, slow)), (e) => e.code === 'RATE_LIMITED' && e.retryAfterMs === 30000);
});

test('stackoverflow: declares its terms, needs no key, and keeps derived scores off until the terms say otherwise', () => {
  const s = reg.byId.get('stackoverflow');
  assert.equal(s.terms.keyRequired, false);
  assert.equal(s.terms.derivedMetricsAllowed, false);
  assert.match(s.terms.attribution, /Stack Overflow/);
  assert.equal(s.terms.checkedOn, '2026-12-15');
  assert.deepEqual(s.hosts, ['api.stackexchange.com']);
  assert.equal(s.ready({}).ok, true);
});
