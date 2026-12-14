'use strict';

const KINDS = ['post', 'comment', 'repo', 'issue', 'video'];
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

function clean(v, max) {
  return typeof v === 'string' ? v.replace(CONTROL, '').replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function cleanUrl(v) {
  if (typeof v !== 'string' || v.length > 2000) return '';
  try {
    const u = new URL(v.trim());
    if (!/^https?:$/.test(u.protocol) || u.username || u.password) return '';
    return u.href;
  } catch {
    return '';
  }
}

// Checks and cleans one item returned by a source. Throws Error('invalid_item: ...') when it cannot be used.
// Text fields are plain text: the UI must escape them.
function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('invalid_item: not an object');
  const idRaw = raw.external_id;
  const external_id = typeof idRaw === 'string' || typeof idRaw === 'number' ? String(idRaw).trim() : '';
  if (!external_id || external_id.length > 200) throw new Error('invalid_item: external_id');
  const url = cleanUrl(raw.url);
  if (!url) throw new Error('invalid_item: url');
  let title = clean(raw.title, 500);
  const snippet = clean(raw.snippet, 1000);
  if (!title && !snippet) throw new Error('invalid_item: no title or snippet');
  if (!title) title = snippet.slice(0, 80);
  let published_at = null;
  if (raw.published_at) {
    const d = new Date(raw.published_at);
    if (!Number.isNaN(d.getTime())) published_at = d.toISOString();
  }
  const metrics = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw.metrics && typeof raw.metrics === 'object' ? raw.metrics : {})) {
    if (count >= 8) break;
    if (/^[a-z_]{1,20}$/.test(k) && Number.isFinite(v) && v >= 0) {
      metrics[k] = Math.round(v);
      count += 1;
    }
  }
  return {
    external_id,
    url,
    link: cleanUrl(raw.link) || null,
    title,
    snippet,
    author: clean(raw.author, 100),
    author_url: cleanUrl(raw.author_url) || null,
    published_at,
    metrics,
    kind: KINDS.includes(raw.kind) ? raw.kind : 'post',
  };
}

module.exports = { normalizeItem, KINDS };
