'use strict';

// Item text comes from strangers: it is only ever put into the page with textContent, never as HTML.
const $ = (id) => document.getElementById(id);
const state = { me: null, sources: [], brands: [], brand: null, source: null, offset: 0, q: '' };

async function api(path, opts = {}) {
  const res = await fetch(path, { credentials: 'include', ...opts, headers: { 'X-Requested-With': 'socialwatcher', ...(opts.headers || {}) } });
  let body = {};
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) throw new Error(body.error || `http_${res.status}`);
  return body;
}

const el = (tag, text, cls) => {
  const n = document.createElement(tag);
  if (text !== undefined && text !== null) n.textContent = String(text);
  if (cls) n.className = cls;
  return n;
};
const safeHref = (u) => (typeof u === 'string' && /^https:\/\//i.test(u) ? u : null);
const showError = (e) => {
  const msg = e ? e.message || String(e) : '';
  $('error').textContent = e ? friendly(msg) : '';
  $('signin').hidden = !(msg === 'sign_in_required' || (msg === 'rate_limited' && !state.me)); // a signed-out visitor who hit the address limit still needs the sign-in link
};
function friendly(code) {
  return ({
    sign_in_required: 'Please sign in.', no_access: 'Your account is not a member of any team yet. Ask an admin to add you.',
    admin_only: 'Only admins can do that.', scan_too_soon: 'A scan just ran. Try again in a minute.', scan_in_progress: 'A scan is already running.',
    rate_limited: 'Too many requests. Wait a moment and try again.',
  })[code] || `Something went wrong (${code}).`;
}

function renderBrands() {
  const ul = $('brands');
  ul.replaceChildren();
  for (const b of state.brands) {
    const li = el('li');
    const btn = el('button', b.name);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', String(state.brand && state.brand.brand_id === b.brand_id));
    btn.addEventListener('click', () => selectBrand(b));
    li.append(btn);
    ul.append(li);
  }
  $('empty').hidden = state.brands.length > 0;
}

function renderTabs() {
  const tabs = $('tabs');
  tabs.replaceChildren();
  const enabled = state.brand.enabled_sources.length ? state.brand.enabled_sources : state.sources.map((s) => s.id);
  const shown = state.sources.filter((s) => enabled.includes(s.id));
  const all = [{ id: null, label: 'All' }, ...shown];
  for (const s of all) {
    const b = el('button', s.label);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(state.source === s.id));
    b.addEventListener('click', () => { state.source = s.id; state.offset = 0; renderTabs(); loadItems(true); });
    tabs.append(b);
  }
  const src = state.sources.find((s) => s.id === state.source);
  $('attribution').textContent = src && src.terms.attribution ? src.terms.attribution : '';
}

function renderItem(it) {
  const li = el('li');
  const href = safeHref(it.url);
  if (href) {
    const a = el('a', it.title || it.url);
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    li.append(a);
  } else {
    li.append(el('strong', it.title || '(untitled)'));
  }
  if (it.snippet) li.append(el('div', it.snippet));
  const src = state.sources.find((s) => s.id === it.source);
  const parts = [src ? src.label : it.source, it.author, it.published_at ? new Date(it.published_at).toLocaleString() : null].filter(Boolean);
  li.append(el('div', parts.join(' · '), 'meta'));
  return li;
}

async function loadItems(reset) {
  showError(null);
  if (reset) { state.offset = 0; $('items').replaceChildren(); }
  const params = new URLSearchParams({ limit: '30', offset: String(state.offset) });
  if (state.source) params.set('source', state.source);
  if (state.q) params.set('q', state.q);
  try {
    const { items, next_offset: next } = await api(`/api/brands/${encodeURIComponent(state.brand.brand_id)}/items?${params}`);
    for (const it of items) $('items').append(renderItem(it));
    if (reset && !items.length) $('items').append(el('li', 'Nothing here yet.', 'muted'));
    state.offset = next === null ? state.offset : next;
    $('more').hidden = next === null;
  } catch (e) { showError(e); }
}

async function loadRuns() {
  try {
    const { runs } = await api(`/api/brands/${encodeURIComponent(state.brand.brand_id)}/runs`);
    const body = $('runs').querySelector('tbody');
    body.replaceChildren();
    for (const r of runs.slice(0, 15)) {
      const tr = el('tr');
      for (const v of [r.source, r.term, r.error ? `${r.status} (${r.error})` : r.status, r.items_found, r.items_new]) tr.append(el('td', v));
      body.append(tr);
    }
  } catch (e) { showError(e); }
}

async function selectBrand(b) {
  state.brand = b;
  state.source = null;
  state.q = '';
  $('q').value = '';
  $('view').hidden = false;
  $('brand-name').textContent = b.name;
  $('terms').textContent = `Watching for: ${b.terms.join(', ')}`;
  $('scan').hidden = state.me.role !== 'admin';
  renderBrands();
  renderTabs();
  await Promise.all([loadItems(true), loadRuns()]);
}

async function scanNow() {
  const btn = $('scan');
  btn.disabled = true;
  $('scan-msg').textContent = 'Scanning...';
  showError(null);
  try {
    const out = await api(`/api/brands/${encodeURIComponent(state.brand.brand_id)}/scan`, { method: 'POST' });
    const neu = out.runs.reduce((n, r) => n + (r.items_new || 0), 0);
    const skipped = out.skipped_day_limited.length ? ` Not run from here: ${out.skipped_day_limited.join(', ')} (daily limit).` : '';
    $('scan-msg').textContent = `Done. ${neu} new.${skipped}`;
    await Promise.all([loadItems(true), loadRuns(), loadHealth(), loadActivity()]);
  } catch (e) { $('scan-msg').textContent = ''; showError(e); } finally { btn.disabled = false; }
}

async function start() {
  try {
    state.me = await api('/api/me');
    $('who').textContent = `${state.me.tenant.name} · ${state.me.role}`;
    if (state.me.signout_zaid) {
      // Catalyst's own sign-out address on this host; it ends the session and returns to this page.
      $('signout').href = `/accounts/p/${state.me.signout_zaid}/logout?servicename=ZohoCatalyst&serviceurl=${encodeURIComponent(`${location.origin}/`)}`;
      $('signout').hidden = false;
    }
    state.sources = (await api('/api/sources')).sources;
    state.brands = (await api('/api/brands')).brands;
    renderBrands();
    if (state.me.role === 'admin') { $('members').hidden = false; $('activity').hidden = false; $('health').hidden = false; await loadMembers(); await loadActivity(); await loadHealth(); }
    if (state.brands.length) await selectBrand(state.brands[0]);
  } catch (e) { showError(e); }
}

const STATE_TEXT = { ok: 'OK', paused: 'Paused', failing: 'Failing', needs_key: 'Needs a key', idle: 'Not run yet' };
const KEY_TEXT = { present: 'set', missing: 'missing', not_needed: 'not needed' };
const when = (iso) => (iso ? new Date(iso).toLocaleString() : 'never');
async function loadHealth() {
  const { sources } = await api('/api/health/sources');
  $('health-list').querySelector('tbody').replaceChildren(...sources.map((h) => {
    const tr = el('tr');
    const note = h.paused_until ? `paused until ${when(h.paused_until)}` : (h.last_error ? `${h.last_error.code} (${when(h.last_error.at)})` : '');
    tr.append(el('td', h.label), el('td', STATE_TEXT[h.state] || h.state, `state-${h.state}`), el('td', h.key === 'missing' && h.missing.length ? `missing: ${h.missing.join(', ')}` : (KEY_TEXT[h.key] || h.key)), el('td', when(h.last_run_at)), el('td', when(h.last_success_at)), el('td', note));
    return tr;
  }));
}

const ACTION_TEXT = { member_added: 'added a member', member_changed: 'changed a role', member_removed: 'removed a member', scan_started: 'started a scan' };
async function loadActivity() {
  const { entries } = await api('/api/audit');
  $('audit-list').querySelector('tbody').replaceChildren(...entries.map((e) => {
    const tr = el('tr');
    tr.append(el('td', e.at ? new Date(e.at).toLocaleString() : ''), el('td', e.actor_label || ''), el('td', ACTION_TEXT[e.action] || e.action), el('td', [e.target, e.detail].filter(Boolean).join(' · ')));
    return tr;
  }));
}

const MEMBER_ERRORS = {
  bad_email: 'That is not a valid email address.', bad_role: 'Pick a role.', not_yourself: 'You cannot change or remove yourself.',
  last_admin: 'There must be at least one admin.', member_limit: 'This team is at its member limit.', admin_only: 'Only admins can do that.', rate_limited: 'Too many requests. Wait a moment and try again.',
};
async function loadMembers() {
  const { members } = await api('/api/members');
  const body = $('member-list').querySelector('tbody');
  body.replaceChildren(...members.map((m) => {
    const tr = el('tr');
    tr.append(el('td', m.you ? `${m.label} (you)` : m.label), el('td', m.role));
    const td = el('td');
    if (!m.you) {
      const b = el('button', 'Remove');
      b.type = 'button';
      b.addEventListener('click', async () => {
        if (!window.confirm(`Remove ${m.label}? They lose access straight away.`)) return;
        try { await api(`/api/members/${m.id}`, { method: 'DELETE' }); $('member-msg').textContent = 'Removed.'; await loadMembers(); await loadActivity(); } catch (e) { $('member-msg').textContent = MEMBER_ERRORS[e.message] || 'Something went wrong.'; }
      });
      td.append(b);
    }
    tr.append(td);
    return tr;
  }));
}
$('member-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const msg = $('member-msg');
  msg.textContent = '';
  try {
    const r = await api('/api/members', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: $('member-email').value, role: $('member-role').value }) });
    $('member-email').value = '';
    msg.textContent = `Saved ${r.label} as ${r.role}. Ask them to sign in with Zoho.`;
    await loadMembers();
    await loadActivity();
  } catch (e) { msg.textContent = MEMBER_ERRORS[e.message] || 'Something went wrong.'; }
});

let timer = null;
$('q').addEventListener('input', (ev) => {
  clearTimeout(timer);
  timer = setTimeout(() => { state.q = ev.target.value.trim(); loadItems(true); }, 300);
});
$('more').addEventListener('click', () => loadItems(false));
$('scan').addEventListener('click', scanNow);
start();
