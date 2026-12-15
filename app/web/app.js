'use strict';

// Item text comes from strangers: it is only ever put into the page with textContent, never as HTML.
const $ = (id) => document.getElementById(id);
const state = { filters: [], range: 30, editing: null, me: null, sources: [], brands: [], brand: null, source: null, offset: 0, q: '' };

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
    bad_terms: 'Give at least one search word (up to 20, each under 100 characters).', bad_exclude: 'Ignore words: up to 20, each under 100 characters.', bad_exclude_authors: 'Ignored authors: up to 20, each under 100 characters.',
    filter_limit: 'This brand has 20 saved views already. Delete one first.', empty_filter: 'Pick a source tab or type a search first.', bad_query: 'That search text is not allowed.',
    brand_exists: 'A brand with that name already exists in this team.', brand_limit: 'This team has reached its brand limit.', bad_sources: 'Pick at least one source.', bad_name: 'Give the brand a name.',
    brand_paused: 'This brand is paused. Edit it to resume scans.', bad_brand: 'That brand could not be saved.', nothing_to_change: 'Nothing to change.',
    exclude_matches_term: 'An ignore word is the same as a search word, which would hide everything.', too_large: 'That is too much text.',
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
  updateExport();
  renderFilters();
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

function showBrandWords() {
  const b = state.brand;
  $('terms').textContent = `Watching for: ${b.terms.join(', ')}`;
  const ex = b.exclude_terms || [];
  const au = b.exclude_authors || [];
  $('ignored').textContent = [ex.length ? `Ignoring items that mention: ${ex.join(', ')}` : '', au.length ? `Ignoring authors: ${au.join(', ')}` : '', 'Bot accounts are always ignored.'].filter(Boolean).join(' · ');
}

// The export follows what is on screen: the chosen source tab and the search box.
function updateExport() {
  if (!state.brand) return;
  const params = new URLSearchParams();
  if (state.source) params.set('source', state.source);
  if (state.q) params.set('q', state.q);
  const qs = params.toString();
  $('export').href = `/api/brands/${encodeURIComponent(state.brand.brand_id)}/export.csv${qs ? `?${qs}` : ''}`;
}

// Colours for up to six sources; a source keeps the same colour in the legend and the bars. Text labels carry the meaning too.
const PALETTE = ['#2563eb', '#d97706', '#059669', '#7c3aed', '#db2777', '#0891b2'];
const SVGNS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, text) => {
  const n = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  if (text !== undefined) n.textContent = text;
  return n;
};
const colourOf = (id) => PALETTE[Math.max(0, state.sources.findIndex((s) => s.id === id)) % PALETTE.length];
const labelOf = (id) => { const s = state.sources.find((x) => x.id === id); return s ? s.label : id; };

function renderRange() {
  const box = $('range');
  box.replaceChildren();
  for (const d of [7, 30, 90]) {
    const b = el('button', `${d} days`);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(state.range === d));
    b.addEventListener('click', () => { state.range = d; renderRange(); loadChart(); });
    box.append(b);
  }
}

function drawChart(st) {
  const W = 640; const H = 170; const L = 34; const B = 22; const T = 8; const R = 6;
  const body = $('chart-body');
  body.replaceChildren();
  const max = Math.max(1, ...st.days.map((d) => d.total));
  const top = max <= 4 ? 4 : Math.ceil(max / 4) * 4; // a round top so the axis reads cleanly
  const plotW = W - L - R; const plotH = H - T - B;
  const slot = plotW / st.days.length; const barW = Math.max(2, slot * 0.7);
  const ids = Object.keys(st.by_source).sort();
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, width: '100%', role: 'img', 'aria-label': `${st.total} items in the last ${st.range_days} days, ${st.from} to ${st.to}` });
  for (const frac of [0, 0.5, 1]) {
    const y = T + plotH - plotH * frac;
    root.append(svg('line', { x1: L, x2: W - R, y1: y, y2: y, stroke: '#d5d9df', 'stroke-width': 1 }));
    root.append(svg('text', { x: L - 4, y: y + 3, 'text-anchor': 'end', 'font-size': 10, fill: '#59616b' }, Math.round(top * frac)));
  }
  st.days.forEach((d, i) => {
    let y = T + plotH;
    const x = L + i * slot + (slot - barW) / 2;
    const g = svg('g');
    g.append(svg('title', {}, `${d.date}: ${d.total} item${d.total === 1 ? '' : 's'}${ids.filter((id) => d.by_source[id]).map((id) => `, ${labelOf(id)} ${d.by_source[id]}`).join('')}`));
    for (const id of ids) {
      const n = d.by_source[id] || 0;
      if (!n) continue;
      const h = (n / top) * plotH;
      y -= h;
      g.append(svg('rect', { x, y, width: barW, height: h, fill: colourOf(id) }));
    }
    root.append(g);
  });
  root.append(svg('text', { x: L, y: H - 6, 'font-size': 10, fill: '#59616b' }, st.from));
  root.append(svg('text', { x: W - R, y: H - 6, 'text-anchor': 'end', 'font-size': 10, fill: '#59616b' }, st.to));
  body.append(root);
  const legend = $('chart-legend');
  legend.replaceChildren();
  for (const id of ids) {
    const li = el('li');
    const sw = svg('svg', { width: 12, height: 12, 'aria-hidden': 'true' });
    sw.append(svg('rect', { width: 12, height: 12, rx: 2, fill: colourOf(id) }));
    li.append(sw, el('span', ` ${labelOf(id)}: ${st.by_source[id]}`));
    legend.append(li);
  }
  $('chart-note').textContent = st.total ? `${st.total} items published in this period${st.undated ? `; ${st.undated} without a date are not shown` : ''}${st.capped ? '; based on the newest 3000 stored items' : ''}.` : 'No items published in this period yet.';
}

async function loadChart() {
  try {
    drawChart(await api(`/api/brands/${encodeURIComponent(state.brand.brand_id)}/stats?days=${state.range}`));
  } catch (e) { $('chart-body').replaceChildren(el('p', 'The chart is not available right now.', 'muted')); $('chart-legend').replaceChildren(); $('chart-note').textContent = ''; if (e.message === 'rate_limited') showError(e); }
}

// Saved views: a source tab and/or a search text, shared by the team. Anyone can use one; admins save and delete.
const sameView = (f) => (f.source || null) === (state.source || null) && (f.q || '') === (state.q || '');
function renderFilters() {
  const admin = state.me && state.me.role === 'admin';
  $('filters').hidden = !state.brand || (!state.filters.length && !admin);
  const ul = $('filter-list');
  ul.replaceChildren();
  for (const f of state.filters) {
    const li = el('li');
    const use = el('button', f.name);
    use.type = 'button';
    use.title = [f.source ? labelOf(f.source) : '', f.q ? `"${f.q}"` : ''].filter(Boolean).join(' + ');
    use.setAttribute('aria-pressed', String(sameView(f)));
    use.addEventListener('click', () => {
      state.source = f.source || null; state.q = f.q || ''; state.offset = 0;
      $('q').value = state.q;
      renderTabs();
      loadItems(true);
    });
    li.append(use);
    if (admin) {
      const del = el('button', '×', 'del');
      del.type = 'button';
      del.setAttribute('aria-label', `Delete saved view ${f.name}`);
      del.addEventListener('click', async () => {
        showError(null);
        try { await api(`/api/brands/${encodeURIComponent(state.brand.brand_id)}/filters/${f.filter_id}`, { method: 'DELETE' }); await loadFilters(); await loadActivity(); } catch (e) { showError(e); }
      });
      li.append(del);
    }
    ul.append(li);
  }
  $('filter-save').hidden = !admin || !(state.source || state.q) || !$('filter-form').hidden;
}

async function loadFilters() {
  try { state.filters = (await api(`/api/brands/${encodeURIComponent(state.brand.brand_id)}/filters`)).filters; } catch { state.filters = []; }
  renderFilters();
}

async function selectBrand(b) {
  state.brand = b;
  state.source = null;
  state.q = '';
  $('q').value = '';
  $('view').hidden = false;
  $('brand-name').textContent = b.name;
  showBrandWords();
  $('brand-form').hidden = true;
  $('scan').hidden = state.me.role !== 'admin';
  $('edit-brand').hidden = state.me.role !== 'admin';
  $('scan').disabled = b.status === 'paused';
  $('scan-msg').textContent = b.status === 'paused' ? 'Paused: no scans until you edit the brand.' : '';
  $('export').hidden = state.me.role !== 'admin';
  updateExport();
  renderBrands();
  renderTabs();
  renderRange();
  state.filters = [];
  await Promise.all([loadFilters(), loadItems(true), loadRuns(), loadChart()]);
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
    await Promise.all([loadItems(true), loadRuns(), loadHealth(), loadActivity(), loadChart()]);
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
    if (state.me.role === 'admin') { $('new-brand').hidden = false; $('empty-hint').textContent = 'Use "New brand" to add one.'; $('members').hidden = false; $('activity').hidden = false; $('health').hidden = false; await loadMembers(); await loadActivity(); await loadHealth(); }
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

const ACTION_TEXT = { member_added: 'added a member', member_changed: 'changed a role', member_removed: 'removed a member', scan_started: 'started a scan', filter_saved: 'saved a view', filter_deleted: 'deleted a saved view', brand_added: 'added a brand', brand_changed: 'changed a brand', export_downloaded: 'downloaded a CSV export' };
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
$('filter-save').addEventListener('click', () => { $('filter-form').hidden = false; $('filter-save').hidden = true; $('filter-name').value = ''; $('filter-name').focus(); });
$('filter-cancel').addEventListener('click', () => { $('filter-form').hidden = true; renderFilters(); });
$('filter-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  showError(null);
  try {
    await api(`/api/brands/${encodeURIComponent(state.brand.brand_id)}/filters`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: $('filter-name').value.trim(), source: state.source || '', q: state.q || '' }),
    });
    $('filter-form').hidden = true;
    await loadFilters();
    await loadActivity();
  } catch (e) { showError(e); }
});
const slug = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const lines = (id) => $(id).value.split('\n').map((x) => x.trim()).filter(Boolean);

// One form for both a new brand (brand = null) and editing the open one.
function openBrandForm(brand) {
  state.editing = brand;
  $('brand-title').textContent = brand ? `Edit ${brand.name}` : 'New brand';
  $('bf-name').value = brand ? brand.name : '';
  $('brand-terms').value = brand ? brand.terms.join('\n') : '';
  $('brand-exclude').value = brand ? (brand.exclude_terms || []).join('\n') : '';
  $('brand-exclude-authors').value = brand ? (brand.exclude_authors || []).join('\n') : '';
  $('bf-paused').checked = Boolean(brand && brand.status === 'paused');
  $('bf-paused-row').hidden = !brand;
  const box = $('bf-sources');
  box.replaceChildren(el('legend', 'Sources'));
  const on = brand ? (brand.enabled_sources.length ? brand.enabled_sources : state.sources.map((x) => x.id)) : state.sources.map((x) => x.id);
  for (const src of state.sources) {
    const lab = el('label', ` ${src.label}${src.ready ? '' : ' (needs a key, will be skipped)'}`);
    const cb = el('input');
    cb.type = 'checkbox'; cb.value = src.id; cb.checked = on.includes(src.id);
    lab.prepend(cb);
    box.append(lab);
  }
  $('brand-msg').textContent = '';
  showError(null);
  $('brand-form').hidden = false;
  $('bf-name').focus();
}
$('edit-brand').addEventListener('click', () => openBrandForm(state.brand));
$('new-brand').addEventListener('click', () => openBrandForm(null));
$('brand-cancel').addEventListener('click', () => { $('brand-form').hidden = true; });
$('brand-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const payload = {
    name: $('bf-name').value.trim(), terms: lines('brand-terms'), exclude_terms: lines('brand-exclude'), exclude_authors: lines('brand-exclude-authors'),
    enabled_sources: [...document.querySelectorAll('#bf-sources input:checked')].map((c) => c.value),
  };
  $('brand-msg').textContent = 'Saving...';
  showError(null);
  try {
    let saved;
    if (state.editing) {
      payload.status = $('bf-paused').checked ? 'paused' : 'active';
      saved = await api(`/api/brands/${encodeURIComponent(state.editing.brand_id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    } else {
      const id = slug(payload.name);
      if (!id) throw new Error('bad_name');
      saved = await api('/api/brands', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, brand_id: id }) });
    }
    state.brands = (await api('/api/brands')).brands;
    $('brand-form').hidden = true;
    $('brand-msg').textContent = '';
    renderBrands();
    await selectBrand(state.brands.find((x) => x.brand_id === saved.brand_id) || state.brands[0]);
    await loadActivity();
  } catch (e) { $('brand-msg').textContent = ''; showError(e); }
});
$('q').addEventListener('input', (ev) => {
  clearTimeout(timer);
  timer = setTimeout(() => { state.q = ev.target.value.trim(); loadItems(true); }, 300);
});
$('more').addEventListener('click', () => loadItems(false));
$('scan').addEventListener('click', scanNow);
start();
