'use strict';

const { stripHtml } = require('../core/text');

const BASE = 'https://hn.algolia.com/api/v1/search_by_date';
const PAGE_URL = 'https://news.ycombinator.com/';

function toItem(h) {
  if (!h || !h.objectID) return null;
  const isComment = Array.isArray(h._tags) && h._tags.includes('comment');
  return {
    external_id: h.objectID,
    url: `${PAGE_URL}item?id=${encodeURIComponent(h.objectID)}`, // the discussion page
    link: isComment ? h.story_url || null : h.url || null, // the linked article, when there is one
    title: isComment ? `Comment on: ${h.story_title || 'a story'}` : h.title || h.story_title || '',
    snippet: stripHtml(isComment ? h.comment_text : h.story_text),
    author: h.author,
    author_url: h.author ? `${PAGE_URL}user?id=${encodeURIComponent(h.author)}` : null,
    published_at: h.created_at,
    metrics: { score: h.points, comments: h.num_comments },
    kind: isComment ? 'comment' : 'post',
  };
}

module.exports = {
  id: 'hackernews',
  label: 'Hacker News',
  terms: {
    termsUrl: 'https://hn.algolia.com/api',
    keyRequired: false,
    attribution: 'Data from Hacker News via Algolia',
    retentionDays: null,
    derivedMetricsAllowed: true,
    checkedOn: null, // 2026-12-14: no readable terms found, see docs/SOURCE-TERMS.md; stays null until they are found
  },
  hosts: ['hn.algolia.com'],
  envKeys: [],
  limits: { perMinute: 60, perDay: null },
  ready() { return { ok: true, missing: [] }; },

  async search({ term, since, cursor, limit }, ctx) {
    const n = Number(cursor);
    const page = cursor != null && Number.isInteger(n) && n >= 0 ? n : 0;
    const params = new URLSearchParams({
      query: `"${String(term).replace(/"/g, '')}"`, // phrase match; unquoted, any single word matches
      tags: '(story,comment)',
      hitsPerPage: String(Math.min(limit || 50, 100)),
      page: String(page),
    });
    if (since) {
      const secs = Math.floor(Date.parse(since) / 1000);
      if (Number.isFinite(secs)) params.set('numericFilters', `created_at_i>${secs}`);
    }
    const body = await ctx.getJson(`${BASE}?${params}`);
    const hits = Array.isArray(body.hits) ? body.hits : [];
    const nbPages = Number(body.nbPages) || 0;
    return { items: hits.map(toItem).filter(Boolean), next: page + 1 < nbPages ? page + 1 : null };
  },
};
