'use strict';

const { markdownToText } = require('../core/text');

const BASE = 'https://api.github.com/search/issues';
const MAX_RESULTS = 1000; // GitHub search never returns more than this per query

function toItem(i) {
  if (!i || i.id == null) return null;
  return {
    external_id: String(i.id),
    url: i.html_url,
    title: i.title,
    snippet: markdownToText(i.body),
    author: i.user && i.user.login,
    author_url: i.user && i.user.html_url,
    published_at: i.created_at,
    metrics: { comments: i.comments },
    kind: 'issue', // issues and pull requests
  };
}

module.exports = {
  id: 'github',
  label: 'GitHub issues and pull requests',
  terms: {
    termsUrl: 'https://docs.github.com/en/site-policy/github-terms/github-terms-of-service',
    keyRequired: false,
    retentionDays: null,
    derivedMetricsAllowed: true,
    checkedOn: '2026-12-10',
  },
  hosts: ['api.github.com'],
  envKeys: ['GITHUB_TOKEN'],
  // GitHub allows 10 search requests a minute without a token and 30 with one; stay a little under.
  limits: (env) => (env && env.GITHUB_TOKEN ? { perMinute: 25, perDay: null } : { perMinute: 8, perDay: null }),
  ready() { return { ok: true, missing: [] }; },

  async search({ term, since, cursor, limit }, ctx) {
    const n = Number(cursor);
    const page = cursor != null && Number.isInteger(n) && n >= 1 ? n : 1;
    const perPage = Math.min(limit || 50, 100);
    let q = `"${String(term).replace(/"/g, '')}" is:public`;
    const day = since ? String(since).slice(0, 10) : '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) q += ` created:>=${day}`;
    const params = new URLSearchParams({ q, sort: 'created', order: 'desc', per_page: String(perPage), page: String(page) });
    const headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'socialwatcher' };
    if (ctx.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${ctx.env.GITHUB_TOKEN}`;
    const body = await ctx.getJson(`${BASE}?${params}`, headers);
    const items = (Array.isArray(body.items) ? body.items : []).map(toItem).filter(Boolean);
    const total = Math.min(Number(body.total_count) || 0, MAX_RESULTS);
    return { items, next: items.length && page * perPage < total ? page + 1 : null };
  },
};
