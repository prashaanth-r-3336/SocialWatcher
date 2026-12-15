'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadSources, validateSource, limitsFor, canDerive } = require('../core/registry');
const { normalizeItem } = require('../core/item');
const { makeFetch, makeGetJson } = require('../core/http');
const { createQuota } = require('../core/quota');
const { dayKey, msUntilNextDay } = require('../core/time');
const { stripHtml, markdownToText } = require('../core/text');
const { makeSource, jsonResponse, fakeFetch } = require('../test-support/helpers');

// ---- registry

test('registry loads the real sources, sorted, all valid', () => {
  const reg = loadSources(path.join(__dirname, '..', 'sources'));
  assert.deepEqual(reg.list.map((s) => s.id), ['github', 'hackernews', 'stackoverflow', 'youtube']);
  assert.equal(reg.byId.get('youtube').terms.retentionDays, 30);
});

test('registry rejects sources that break the contract', () => {
  const bad = [
    [{ id: 'Bad Id' }, /id must match/],
    [{ label: '' }, /label/],
    [{ terms: { ...makeSource().terms, termsUrl: 'http://x.test' } }, /https URL/],
    [{ terms: { ...makeSource().terms, retentionDays: 0 } }, /retentionDays/],
    [{ terms: { ...makeSource().terms, derivedMetricsAllowed: 'yes' } }, /derivedMetricsAllowed/],
    [{ terms: { ...makeSource().terms, checkedOn: 'yesterday' } }, /checkedOn/],
    [{ hosts: [] }, /hosts/],
    [{ hosts: ['Not A Host'] }, /hosts/],
    [{ envKeys: ['lower'] }, /envKeys/],
    [{ limits: { perMinute: 0, perDay: null } }, /perMinute/],
    [{ limits: { perMinute: 5, perDay: 0 } }, /perDay/],
    [{ limits: { perMinute: 5, perDay: null, dayZone: 'Mars/Base' } }, /dayZone/],
    [{ ready: null }, /ready/],
    [{ search: null }, /search/],
  ];
  for (const [over, re] of bad) assert.throws(() => validateSource(makeSource(over)), re, JSON.stringify(Object.keys(over)));
  assert.throws(() => validateSource(null), /must export an object/);
});

test('registry skips files starting with _ and refuses duplicate ids', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sw-src-'));
  const body = (id) => `module.exports = ${JSON.stringify({ ...makeSource({ id }), ready: undefined, search: undefined })};`;
  const withFns = (id) => `const s = ${JSON.stringify({ ...makeSource({ id }), ready: undefined, search: undefined })}; s.ready = () => ({ ok: true, missing: [] }); s.search = async () => ({ items: [], next: null }); module.exports = s;`;
  fs.writeFileSync(path.join(dir, '_ignored.js'), 'throw new Error("must not load");');
  fs.writeFileSync(path.join(dir, 'a.js'), withFns('aaa'));
  assert.deepEqual(loadSources(dir).list.map((s) => s.id), ['aaa']);
  fs.writeFileSync(path.join(dir, 'b.js'), withFns('aaa'));
  assert.throws(() => loadSources(dir), /duplicate id/);
  assert.ok(body('x'));
});

test('limits can depend on the environment, and canDerive follows the terms', () => {
  const reg = loadSources(path.join(__dirname, '..', 'sources'));
  const gh = reg.byId.get('github');
  assert.equal(limitsFor(gh, {}).perMinute, 8);
  assert.equal(limitsFor(gh, { GITHUB_TOKEN: 'x' }).perMinute, 25);
  assert.equal(canDerive(reg.byId.get('youtube')), false);
  assert.equal(canDerive(reg.byId.get('hackernews')), true);
});

// ---- item normalisation

test('normalizeItem cleans fields and rejects unusable items', () => {
  const ok = normalizeItem({
    external_id: 42, url: ' https://example.com/a ', title: '  Hello\u0000   world ', snippet: 'x'.repeat(2000),
    author: 'me', published_at: '2026-12-01T10:00:00+05:30', metrics: { score: 4.6, Bad: 1, neg: -1, nan: NaN }, kind: 'weird',
  });
  assert.equal(ok.external_id, '42');
  assert.equal(ok.title, 'Hello world');
  assert.equal(ok.snippet.length, 1000);
  assert.equal(ok.published_at, '2026-12-01T04:30:00.000Z');
  assert.deepEqual(ok.metrics, { score: 5 });
  assert.equal(ok.kind, 'post');
  assert.equal(ok.link, null);

  assert.throws(() => normalizeItem(null), /invalid_item/);
  assert.throws(() => normalizeItem({ external_id: '', url: 'https://a.test', title: 't' }), /external_id/);
  assert.throws(() => normalizeItem({ external_id: 'x'.repeat(201), url: 'https://a.test', title: 't' }), /external_id/);
  assert.throws(() => normalizeItem({ external_id: '1', url: 'javascript:alert(1)', title: 't' }), /url/);
  assert.throws(() => normalizeItem({ external_id: '1', url: 'https://u:p@a.test/', title: 't' }), /url/);
  assert.throws(() => normalizeItem({ external_id: '1', url: 'https://a.test/' }), /no title/);
  assert.equal(normalizeItem({ external_id: '1', url: 'https://a.test/', snippet: 'only a snippet' }).title, 'only a snippet');
  assert.equal(normalizeItem({ external_id: '1', url: 'https://a.test/', title: 't', published_at: 'nonsense' }).published_at, null);
  assert.equal(normalizeItem({ external_id: '1', url: 'https://a.test/', title: 't', link: 'file:///etc/passwd' }).link, null);
});

test('stripHtml returns plain text', () => {
  assert.equal(stripHtml('<p>a &amp; b</p><p>c<br/>d</p>'), 'a & b c d');
  assert.equal(stripHtml(null), '');
});

// ---- guarded fetch

test('guarded fetch refuses undeclared hosts, plain http, credentials and bad URLs', async () => {
  const f = fakeFetch(() => jsonResponse({}));
  const g = makeFetch({ hosts: ['api.example.com'], fetchImpl: f });
  await assert.rejects(() => g('https://evil.example.net/x'), { code: 'host_not_allowed' });
  await assert.rejects(() => g('http://api.example.com/x'), { code: 'https_only' });
  await assert.rejects(() => g('https://user:pw@api.example.com/x'), { code: 'credentials_in_url' });
  await assert.rejects(() => g('not a url'), { code: 'bad_url' });
  assert.equal(f.calls.length, 0);
  assert.equal((await g('https://API.example.com/ok')).status, 200);
  assert.equal(f.calls[0].init.method, 'GET');
  assert.equal(f.calls[0].init.redirect, 'manual');
});

test('guarded fetch refuses redirects and oversized responses', async () => {
  const redirect = makeFetch({ hosts: ['api.example.com'], fetchImpl: async () => new Response('', { status: 302, headers: { location: 'https://evil.test/' } }) });
  await assert.rejects(() => redirect('https://api.example.com/x'), { code: 'redirect_refused' });
  const declared = makeFetch({ hosts: ['api.example.com'], maxBytes: 10, fetchImpl: async () => new Response('x', { headers: { 'content-length': '999' } }) });
  await assert.rejects(() => declared('https://api.example.com/x'), { code: 'response_too_large' });
  const streamed = makeFetch({ hosts: ['api.example.com'], maxBytes: 10, fetchImpl: async () => new Response('x'.repeat(50)) });
  await assert.rejects(() => streamed('https://api.example.com/x'), { code: 'response_too_large' });
});

test('guarded fetch times out and reports network failures', async () => {
  const hang = makeFetch({
    hosts: ['api.example.com'], timeoutMs: 20,
    fetchImpl: (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))),
  });
  await assert.rejects(() => hang('https://api.example.com/x'), { code: 'timeout' });
  const down = makeFetch({ hosts: ['api.example.com'], fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(() => down('https://api.example.com/x'), { code: 'network_error' });
});

test('getJson maps rate limits, quota errors and failures to codes', async () => {
  const now = () => Date.parse('2026-12-10T20:00:00Z'); // 12:00 Pacific
  const run = (res) => makeGetJson(makeFetch({ hosts: ['api.example.com'], fetchImpl: async () => res }), now)('https://api.example.com/x');

  await assert.rejects(() => run(new Response('', { status: 429, headers: { 'retry-after': '5' } })), { code: 'RATE_LIMITED', retryAfterMs: 5000 });
  const reset = String(Math.floor(now() / 1000) + 30);
  await assert.rejects(() => run(new Response('', { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': reset } })), { code: 'RATE_LIMITED', retryAfterMs: 30000 });
  const daily = jsonResponse({ error: { errors: [{ reason: 'quotaExceeded' }] } }, 403);
  await assert.rejects(() => run(daily), (e) => e.code === 'RATE_LIMITED' && e.retryAfterMs === 12 * 3600 * 1000);
  const perSecond = jsonResponse({ error: { errors: [{ reason: 'rateLimitExceeded' }] } }, 403);
  await assert.rejects(() => run(perSecond), { code: 'RATE_LIMITED', retryAfterMs: 60000 });
  await assert.rejects(() => run(jsonResponse({ error: { errors: [{ reason: 'forbidden' }] } }, 403)), { code: 'http_403' });
  await assert.rejects(() => run(jsonResponse({}, 500)), { code: 'http_500' });
  await assert.rejects(() => run(new Response('not json')), { code: 'bad_json' });
  assert.deepEqual(await run(jsonResponse({ a: 1 })), { a: 1 });
});

// ---- quota and time

test('quota enforces a per-minute window and a per-day cap, with the right retry time', () => {
  let t = Date.parse('2026-12-10T10:00:00Z');
  const q = createQuota({ now: () => t });
  const lim = { perMinute: 2, perDay: 3 };
  assert.equal(q.take('s', lim).ok, true);
  t += 10000;
  assert.equal(q.take('s', lim).ok, true);
  const blocked = q.take('s', lim);
  assert.deepEqual([blocked.ok, blocked.reason, blocked.retryAfterMs], [false, 'per_minute', 50000]);
  t += 50000;
  assert.equal(q.take('s', lim).ok, true);
  t += 61000;
  const day = q.take('s', lim);
  assert.equal(day.ok, false);
  assert.equal(day.reason, 'per_day');
  assert.equal(day.retryAfterMs, Date.parse('2026-12-11T00:00:00Z') - t);
  assert.equal(q.take('other', lim).ok, true);
});

test('quota can follow another calendar, such as Pacific midnight', () => {
  let t = Date.parse('2026-12-10T07:30:00Z'); // 23:30 on 9 Dec in Pacific
  const q = createQuota({ now: () => t });
  const lim = { perMinute: 5, perDay: 1, dayZone: 'America/Los_Angeles' };
  assert.equal(q.take('s', lim).ok, true);
  const blocked = q.take('s', lim);
  assert.equal(blocked.reason, 'per_day');
  assert.equal(blocked.retryAfterMs, 30 * 60000);
  t += 31 * 60000; // after Pacific midnight, still the same UTC day
  assert.equal(q.take('s', lim).ok, true);
  assert.equal(dayKey(Date.parse('2026-12-10T07:30:00Z'), 'America/Los_Angeles'), '2026-12-09');
  assert.equal(msUntilNextDay(Date.parse('2026-12-10T20:00:00Z'), 'America/Los_Angeles'), 12 * 3600 * 1000);
});

test('markdownToText keeps the readable words of a pull request description', () => {
  const body = '<!-- attribution: {"a":1} -->\n_Requested by **Santhosh** · [project thread](https://claude.ai/x)_\n\n## Summary\n- Closes the `no login` blocker\n```js\nconst x = 1;\n```\n| a | b |\n|---|---|\n| 1 | 2 |\nSee https://example.com/long/link now <b>ok</b> &amp; done';
  const out = markdownToText(body);
  assert.equal(out, 'Requested by Santhosh · project thread Summary Closes the no login blocker a b 1 2 See now ok & done');
  assert.equal(markdownToText(null), '');
});

test('memory limiter: fixed window, cost, retry time, and bounded size', async () => {
  const { createMemoryLimiter } = require('../core/ratelimit');
  let t = 0;
  const l = createMemoryLimiter({ now: () => t, maxKeys: 3 });
  assert.equal((await l.check('a', 2, 1000)).ok, true);
  assert.equal((await l.check('a', 2, 1000)).ok, true);
  const no = await l.check('a', 2, 1000);
  assert.equal(no.ok, false);
  assert.equal(no.retryAfterMs, 1000);
  assert.equal((await l.check('b', 2, 1000, 3)).ok, false); // a cost above the limit never passes
  t = 1001;
  assert.equal((await l.check('a', 2, 1000)).ok, true);
  for (const k of ['k1', 'k2', 'k3', 'k4', 'k5']) await l.check(k, 1, 100000);
  assert.equal((await l.check('k5', 1, 100000)).ok, false); // newest key still tracked after pruning
});

test('sourceHealth: state per source from recent runs and the source declaration', () => {
  const { sourceHealth } = require('../core/health');
  const { makeSource, registryOf } = require('../test-support/helpers');
  const reg = registryOf([
    makeSource({ id: 'okay', label: 'Okay' }),
    makeSource({ id: 'keyed', label: 'Keyed', terms: { termsUrl: 'https://example.com/t', keyRequired: true, retentionDays: null, derivedMetricsAllowed: true, checkedOn: '2026-12-10' }, envKeys: ['KEY_X'], ready: () => ({ ok: false, missing: ['KEY_X'] }) }),
    makeSource({ id: 'slow', label: 'Slow' }),
    makeSource({ id: 'broken', label: 'Broken' }),
    makeSource({ id: 'never', label: 'Never' }),
  ]);
  const now = Date.parse('2026-12-10T12:00:00Z');
  const run = (source, term, status, o = {}) => ({ source, term, status, error: null, retry_at: null, started_at: '2026-12-10T11:00:00Z', finished_at: '2026-12-10T11:00:05Z', ...o });
  // newest first
  const runs = [
    run('slow', 'a', 'paused', { error: 'rate_limited', retry_at: '2026-12-10T13:00:00Z' }),
    run('broken', 'a', 'failed', { error: 'http_500' }),
    run('broken', 'a', 'done'),
    run('okay', 'a', 'done'),
    run('okay', 'b', 'running', { error: null, finished_at: null }),
    run('slow', 'a', 'done', { finished_at: '2026-12-10T08:00:00Z' }),
  ];
  const h = Object.fromEntries(sourceHealth({ sources: reg, env: {}, runs, now: () => now }).map((x) => [x.id, x]));
  assert.equal(h.okay.state, 'ok');
  assert.equal(h.keyed.state, 'needs_key');
  assert.equal(h.keyed.key, 'missing');
  assert.deepEqual(h.keyed.missing, ['KEY_X']);
  assert.equal(h.okay.key, 'not_needed');
  assert.equal(h.slow.state, 'paused');
  assert.equal(h.slow.paused_until, '2026-12-10T13:00:00Z');
  assert.equal(h.slow.last_success_at, '2026-12-10T08:00:00Z');
  assert.equal(h.broken.state, 'failing');
  assert.deepEqual(h.broken.last_error, { code: 'http_500', at: '2026-12-10T11:00:05Z' });
  assert.equal(h.never.state, 'idle');
  assert.equal(h.never.last_run_at, null);
  // a pause that has already ended no longer counts
  const later = sourceHealth({ sources: reg, env: {}, runs, now: () => Date.parse('2026-12-10T14:00:00Z') }).find((x) => x.id === 'slow');
  assert.equal(later.state, 'ok');
});

test('publicError: only short code-like words reach viewers', () => {
  const { publicError } = require('../core/errors');
  assert.equal(publicError(null), null);
  assert.equal(publicError('rate_limited'), 'rate_limited');
  assert.equal(publicError('RATE_LIMITED'), 'rate_limited');
  assert.equal(publicError('http_500'), 'http_500');
  assert.equal(publicError('not_ready: missing YOUTUBE_API_KEY'), 'not_ready');
  assert.equal(publicError('http_500: https://api.example.com/x?key=abc'), 'error');
  assert.equal(publicError('x'.repeat(60)), 'error');
});

test('csv: every cell is quoted, quotes doubled, formula starters neutralised, and the file starts with a byte-order mark', () => {
  const { toCsv, cell } = require('../core/csv');
  assert.equal(cell('=SUM(A1)'), `"'=SUM(A1)"`);
  assert.equal(cell('+1'), `"'+1"`);
  assert.equal(cell('-1'), `"'-1"`);
  assert.equal(cell('@cmd'), `"'@cmd"`);
  assert.equal(cell('\tx'), `"'\tx"`);
  assert.equal(cell('say "hi", ok'), '"say ""hi"", ok"');
  assert.equal(cell(null), '""');
  assert.equal(cell('line1\r\nline2'), '"line1\nline2"');
  const out = toCsv([{ source: 'hackernews', title: '=1+1', metrics: { points: 5 } }]);
  assert.ok(out.startsWith('﻿source,published_at'));
  assert.match(out, /"hackernews"/);
  assert.match(out, /"'=1\+1"/);
  assert.match(out, /"\{""points"":5\}"/);
});

test('exclude: matches title or snippet, ignoring case, and nothing when the list is empty', () => {
  const { isExcluded } = require('../core/exclude');
  assert.equal(isExcluded({ title: 'Hiring now', snippet: '' }, ['hiring']), true);
  assert.equal(isExcluded({ title: 'x', snippet: 'We are HIRING' }, ['hiring']), true);
  assert.equal(isExcluded({ title: 'x', snippet: 'y' }, ['hiring']), false);
  assert.equal(isExcluded({ title: 'x', snippet: 'y' }, []), false);
  assert.equal(isExcluded({ title: 'x' }, undefined), false);
});

test('brand: exclude words are trimmed, de-duplicated, limited, and may not equal a search word', () => {
  const { cleanBrand } = require('../store/brand');
  const base = { brand_id: 'b1', name: 'B', terms: ['zoho catalyst'], enabled_sources: [] };
  assert.deepEqual(cleanBrand({ ...base, exclude_terms: [' jobs ', 'JOBS', '', 'careers'] }).exclude_terms, ['jobs', 'careers']);
  assert.deepEqual(cleanBrand(base).exclude_terms, []);
  assert.throws(() => cleanBrand({ ...base, exclude_terms: Array.from({ length: 21 }, (_, i) => `w${i}`) }), /bad_exclude/);
  assert.throws(() => cleanBrand({ ...base, exclude_terms: ['x'.repeat(101)] }), /bad_exclude/);
  assert.throws(() => cleanBrand({ ...base, exclude_terms: ['bad\u0000word'] }), /bad_exclude/);
  assert.throws(() => cleanBrand({ ...base, exclude_terms: ['Zoho Catalyst'] }), /exclude_matches_term/);
});

test('stats: counts per UTC day and source inside the window, ignores older and undated items, fills empty days', () => {
  const { buildStats } = require('../core/stats');
  const now = Date.parse('2026-12-14T12:00:00Z');
  const r = buildStats([
    { source: 'hackernews', published_at: '2026-12-14T00:00:00Z' },
    { source: 'github', published_at: '2026-12-14T23:59:59Z' },
    { source: 'hackernews', published_at: '2026-12-13T10:00:00Z' },
    { source: 'hackernews', published_at: '2026-12-08T00:00:00Z' }, // first day of a 7-day window
    { source: 'hackernews', published_at: '2026-12-07T23:59:59Z' }, // one second outside
    { source: 'hackernews', published_at: '2025-01-01T00:00:00Z' },
    { source: 'github', published_at: '2027-01-01T00:00:00Z' },    // future: not in the window
    { source: 'github' },                                          // undated
    { source: 'github', published_at: 'not a date' },
  ], { days: 7, now });
  assert.equal(r.days.length, 7);
  assert.deepEqual([r.from, r.to], ['2026-12-08', '2026-12-14']);
  assert.equal(r.total, 4);
  assert.equal(r.undated, 2);
  assert.deepEqual(r.by_source, { hackernews: 3, github: 1 });
  assert.deepEqual(r.days.map((d) => d.total), [1, 0, 0, 0, 0, 1, 2]);
  assert.deepEqual(r.days[6].by_source, { hackernews: 1, github: 1 });
  assert.throws(() => buildStats([], { days: 5, now }), /bad_range/);
  assert.equal(buildStats([], { days: 90, now }).days.length, 90);
});

test('exclude: bot accounts are always dropped; listed authors match by exact name ignoring case; ignore words still work', () => {
  const { isExcluded, isBotAuthor } = require('../core/exclude');
  assert.equal(isBotAuthor('github-actions[bot]'), true);
  assert.equal(isBotAuthor('Dependabot[BOT]'), true);
  assert.equal(isBotAuthor('robot-fan'), false);
  assert.equal(isBotAuthor('bot'), false);
  assert.equal(isBotAuthor(undefined), false);
  assert.equal(isExcluded({ author: 'github-actions[bot]', title: 'bump(catalyst-by-zoho)' }, [], []), true);
  assert.equal(isExcluded({ author: 'imgbot[bot]', title: 'anything' }), true);
  assert.equal(isExcluded({ author: 'Tejmul', title: 'Zoho Catalyst app' }, [], []), false);
  assert.equal(isExcluded({ author: 'Tejmul', title: 'x' }, [], ['tejmul']), true);   // ignoring case
  assert.equal(isExcluded({ author: 'Tejmul2', title: 'x' }, [], ['tejmul']), false);  // exact name, not a prefix
  assert.equal(isExcluded({ author: 'someone', title: 'This is spam' }, ['spam'], []), true);
  assert.equal(isExcluded({ title: 'no author at all' }, [], ['x']), false);
});

test('cleanBrand: ignored authors are trimmed, lose a leading @, are de-duplicated ignoring case, and are limited', () => {
  const { cleanBrand } = require('../store/brand');
  const base = { brand_id: 'b1', name: 'B', terms: ['a'], enabled_sources: [] };
  assert.deepEqual(cleanBrand({ ...base, exclude_authors: [' @Alice ', 'alice', '', 'Bob'] }).exclude_authors, ['Alice', 'Bob']);
  assert.deepEqual(cleanBrand(base).exclude_authors, []);
  assert.throws(() => cleanBrand({ ...base, exclude_authors: ['x'.repeat(101)] }), /bad_exclude_authors/);
  assert.throws(() => cleanBrand({ ...base, exclude_authors: Array.from({ length: 21 }, (_, i) => `u${i}`) }), /bad_exclude_authors/);
  assert.throws(() => cleanBrand({ ...base, exclude_authors: ['a\nb'] }), /bad_exclude_authors/);
});
