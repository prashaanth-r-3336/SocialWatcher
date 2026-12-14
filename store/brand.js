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

const AUDIT_ACTIONS = new Set(['member_added', 'member_changed', 'member_removed', 'scan_started']);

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
  const name = String(b.name || b.brand_id).trim().slice(0, 200);
  return { brand_id: b.brand_id, name, terms, enabled_sources: enabled, status: b.status === 'paused' ? 'paused' : 'active' };
}

function checkRole(role) {
  if (!ROLES.has(role)) throw new Error('bad_role');
  return role;
}

module.exports = { ID, ROLES, AUDIT_ACTIONS, cleanAudit, userKeyOf, cleanEmail, labelOf, cleanBrand, checkRole };
