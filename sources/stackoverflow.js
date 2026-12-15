'use strict';

const { stripHtml } = require('../core/text');
const { rateLimited } = require('../core/errors');

const BASE = 'https://api.stackexchange.com/2.3/search/advanced';

// A question: its title and tags are the text we keep (the default API filter does not return the body).
function toItem(q) {
  if (!q || !q.question_id || !q.link) return null;
  const owner = q.owner && typeof q.owner === 'object' ? q.owner : {};
  const tags = Array.isArray(q.tags) ? q.tags.filter((t) => typeof t === 'string').slice(0, 10) : [];
  const state = q.is_answered ? 'answered' : 'unanswered';
  return {
    external_id: q.question_id,
    url: q.link,
    title: stripHtml(q.title),
    snippet: [tags.length ? `Tags: ${tags.join(', ')}` : '', state].filter(Boolean).join(' · '),
    author: stripHtml(owner.display_name || ''),
    author_url: owner.link || null,
    published_at: Number.isFinite(q.creation_date) ? new Date(q.creation_date * 1000).toISOString() : null,
    metrics: { score: q.score, answers: q.answer_count, views: q.view_count },
    kind: 'post',
  };
}

// Stack Exchange API terms (read 2026-12-15): the application must visually say the Stack Exchange Network is the
// source; an app that search engines can index must also follow the attribution rules of the Terms of Service (this
// one is behind sign-in). Content is licensed CC BY-SA. The terms page states no retention rule. It does not say
// whether derived scores are allowed, so they stay off until it does. No key is used: the anonymous quota is
// 300 requests a day per address (seen in the API's own quota_max field), and on Catalyst the address is shared.
module.exports = {
  id: 'stackoverflow',
  label: 'Stack Overflow',
  terms: {
    termsUrl: 'https://stackoverflow.com/legal/api-terms-of-use',
    keyRequired: false,
    attribution: 'Source: Stack Overflow, content licensed CC BY-SA',
    retentionDays: null,
    derivedMetricsAllowed: false,
    checkedOn: '2026-12-15',
  },
  hosts: ['api.stackexchange.com'],
  envKeys: [],
  limits: { perMinute: 20, perDay: 150 },
  ready() { return { ok: true, missing: [] }; },

  async search({ term, since, cursor, limit }, ctx) {
    const n = Number(cursor);
    const page = cursor != null && Number.isInteger(n) && n >= 1 ? n : 1;
    const params = new URLSearchParams({
      order: 'desc', sort: 'creation', q: `"${String(term).replace(/"/g, '')}"`, site: 'stackoverflow',
      pagesize: String(Math.min(limit || 50, 100)), page: String(page),
    });
    if (since) {
      const secs = Math.floor(Date.parse(since) / 1000);
      if (Number.isFinite(secs)) params.set('fromdate', String(secs));
    }
    const body = await ctx.getJson(`${BASE}?${params}`);
    // The API can ask callers to wait: honour it before anything else.
    if (Number.isFinite(body.backoff) && body.backoff > 0) throw rateLimited(body.backoff * 1000, 'backoff');
    const rows = Array.isArray(body.items) ? body.items : [];
    return { items: rows.map(toItem).filter(Boolean), next: body.has_more === true ? page + 1 : null };
  },
};
