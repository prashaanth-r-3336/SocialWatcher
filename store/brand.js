'use strict';

const crypto = require('node:crypto');

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const ROLES = new Set(['admin', 'viewer']);

// The key a user is stored under: a hash of the lower-cased email, so no address sits in a table or a query.
function userKeyOf(email) {
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(email.trim()) || email.length > 254) throw new Error('bad_email');
  return crypto.createHash('sha256').update(email.trim().toLowerCase()).digest('hex');
}

// A stricter check than userKeyOf, for an address an admin types in: one plain address, no display name or list.
function cleanEmail(email) {
  const e = typeof email === 'string' ? email.trim() : '';
  if (e.length > 254 || !/^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/.test(e)) throw new Error('bad_email');
  return e.toLowerCase();
}

// What an admin sees in the member list instead of the address: "p***@example.com".
function labelOf(email) {
  const e = cleanEmail(email);
  const at = e.indexOf('@');
  return `${e.slice(0, 1)}***${e.slice(at)}`;
}

const AUDIT_ACTIONS = new Set(['member_added', 'member_changed', 'member_removed', 'scan_started', 'brand_added', 'brand_changed', 'export_downloaded', 'filter_saved', 'filter_deleted']);

// One audit entry. Never holds an email address: the actor is a hash plus a masked label, the target a masked label.
function cleanAudit(a) {
  if (!a || !AUDIT_ACTIONS.has(a.action)) throw new Error('bad_audit_action');
  if (!/^[a-f0-9]{64}$/.test(a.actor_key || '')) throw new Error('bad_user_key');
  const cut = (v, n) => String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001F\u007F]/g, ' ').slice(0, n);
  return { action: a.action, actor_key: a.actor_key, actor_label: cut(a.actor_label, 100), target: cut(a.target, 100), detail: cut(a.detail, 255) };
}

function cleanBrand(b) {
  if (!b || !ID.test(b.brand_id || '')) throw new Error('bad_brand_id');
  const terms = Array.isArray(b.terms) ? b.terms.map((t) => String(t).trim()).filter(Boolean) : [];
  if (!terms.length || terms.length > 20 || terms.some((t) => t.length > 100)) throw new Error('bad_terms');
  const enabled = Array.isArray(b.enabled_sources) ? b.enabled_sources.map(String) : [];
  if (enabled.length > 50 || enabled.some((s) => !/^[a-z][a-z0-9_-]{1,31}$/.test(s))) throw new Error('bad_sources');
  // Words that drop an item: matched anywhere in its title or snippet, ignoring case. Kept apart from the search terms.
  const seen = new Set();
  const exclude = [];
  for (const t of Array.isArray(b.exclude_terms) ? b.exclude_terms : []) {
    const v = String(t).trim();
    if (!v) continue;
    if (v.length > 100 || /[\u0000-\u001F\u007F]/.test(v)) throw new Error('bad_exclude');
    const k = v.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    exclude.push(v);
  }
  if (exclude.length > 20) throw new Error('bad_exclude');
  if (terms.some((t) => seen.has(t.toLowerCase()))) throw new Error('exclude_matches_term'); // it would drop everything the search finds
  // Authors to ignore: exact name (a leading @ is dropped), ignoring case. Bot accounts are always dropped without being listed.
  const authSeen = new Set();
  const excludeAuthors = [];
  for (const t of Array.isArray(b.exclude_authors) ? b.exclude_authors : []) {
    const v = String(t).trim().replace(/^@/, '').trim();
    if (!v) continue;
    if (v.length > 100 || /[\u0000-\u001F\u007F]/.test(v)) throw new Error('bad_exclude_authors');
    const k = v.toLowerCase();
    if (authSeen.has(k)) continue;
    authSeen.add(k);
    excludeAuthors.push(v);
  }
  if (excludeAuthors.length > 20) throw new Error('bad_exclude_authors');
  const name = String(b.name || b.brand_id).trim().slice(0, 200);
  return { brand_id: b.brand_id, name, terms, exclude_terms: exclude, exclude_authors: excludeAuthors, enabled_sources: enabled, status: b.status === 'paused' ? 'paused' : 'active' };
}

// A saved view of a brand's feed: a source tab and/or a search text, with a name. Shared by the whole team.
function cleanFilter(f) {
  if (!f || !/^[a-f0-9]{10}$/.test(f.filter_id || '')) throw new Error('bad_filter');
  const text = (v, max) => String(v === undefined || v === null ? '' : v).trim().slice(0, max + 1);
  const bad = (s) => /[\u0000-\u001F\u007F]/.test(s);
  const name = text(f.name, 60);
  if (!name || name.length > 60 || bad(name)) throw new Error('bad_name');
  const source = text(f.source, 32);
  if (source && !/^[a-z][a-z0-9_-]{1,31}$/.test(source)) throw new Error('bad_source');
  const q = text(f.q, 100);
  if (q.length > 100 || bad(q)) throw new Error('bad_query');
  if (!source && !q) throw new Error('empty_filter');
  const by = f.created_by === undefined || f.created_by === '' ? '' : f.created_by;
  if (by && !/^[a-f0-9]{64}$/.test(by)) throw new Error('bad_user_key');
  return { filter_id: f.filter_id, name, source, q, created_by: by };
}

function checkRole(role) {
  if (!ROLES.has(role)) throw new Error('bad_role');
  return role;
}

module.exports = { ID, ROLES, AUDIT_ACTIONS, cleanAudit, userKeyOf, cleanEmail, labelOf, cleanBrand, cleanFilter, checkRole };
