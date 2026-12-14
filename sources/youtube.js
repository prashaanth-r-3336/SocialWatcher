'use strict';

const { stripHtml } = require('../core/text');

const BASE = 'https://www.googleapis.com/youtube/v3/search';

function toItem(it) {
  const id = it && it.id && it.id.videoId;
  const s = it && it.snippet;
  if (!id || !s) return null;
  return {
    external_id: id,
    url: `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`,
    title: stripHtml(s.title),
    snippet: stripHtml(s.description),
    author: s.channelTitle,
    author_url: s.channelId ? `https://www.youtube.com/channel/${encodeURIComponent(s.channelId)}` : null,
    published_at: s.publishedAt,
    metrics: {}, // no statistics are stored, and no scores are derived (see terms.derivedMetricsAllowed)
    kind: 'video',
  };
}

// YouTube Data API terms (read 2026-12-10): stored API data must be refreshed or deleted within 30 days,
// derived scores or metrics are not allowed, and YouTube must be shown as the source.
module.exports = {
  id: 'youtube',
  label: 'YouTube',
  terms: {
    termsUrl: 'https://developers.google.com/youtube/terms/developer-policies',
    keyRequired: true,
    attribution: 'Source: YouTube',
    retentionDays: 30,
    derivedMetricsAllowed: false,
    checkedOn: '2026-12-10',
  },
  hosts: ['www.googleapis.com'],
  envKeys: ['YOUTUBE_API_KEY'],
  // The default quota allows about 100 searches a day, reset at midnight Pacific time; stay under it.
  limits: { perMinute: 10, perDay: 90, dayZone: 'America/Los_Angeles' },
  ready(env) {
    return env && env.YOUTUBE_API_KEY ? { ok: true, missing: [] } : { ok: false, missing: ['YOUTUBE_API_KEY'] };
  },

  async search({ term, since, cursor, limit }, ctx) {
    const params = new URLSearchParams({
      part: 'snippet', type: 'video', order: 'date', q: term, maxResults: String(Math.min(limit || 50, 50)),
    });
    if (since) {
      const d = new Date(since);
      if (!Number.isNaN(d.getTime())) params.set('publishedAfter', d.toISOString());
    }
    if (cursor) params.set('pageToken', String(cursor));
    // The key goes in a header, not in the URL, so it cannot end up in a log line.
    const body = await ctx.getJson(`${BASE}?${params}`, { 'x-goog-api-key': ctx.env.YOUTUBE_API_KEY, Accept: 'application/json' });
    const items = (Array.isArray(body.items) ? body.items : []).map(toItem).filter(Boolean);
    return { items, next: body.nextPageToken || null };
  },
};
