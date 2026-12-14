'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { validZone } = require('./time');

const ID = /^[a-z][a-z0-9_-]{1,31}$/;
const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

function fail(file, msg) {
  throw new Error(`source ${file}: ${msg}`);
}

function checkLimits(l, file) {
  if (!l || typeof l !== 'object') fail(file, 'limits must be an object');
  if (!Number.isInteger(l.perMinute) || l.perMinute < 1) fail(file, 'limits.perMinute must be a positive integer');
  if (!(l.perDay === null || (Number.isInteger(l.perDay) && l.perDay > 0))) fail(file, 'limits.perDay must be null or a positive integer');
  if (l.dayZone !== undefined && !(typeof l.dayZone === 'string' && validZone(l.dayZone))) fail(file, 'limits.dayZone must be a valid IANA time zone');
}

// Any feature that ranks or scores items from a source must check this first.
function canDerive(src) {
  return src.terms.derivedMetricsAllowed === true;
}

// limits may be a plain object or a function of the environment (for example a higher limit with a token)
function limitsFor(src, env) {
  return typeof src.limits === 'function' ? src.limits(env || {}) : src.limits;
}

function validateSource(src, file = '(inline)') {
  if (!src || typeof src !== 'object') fail(file, 'must export an object');
  if (typeof src.id !== 'string' || !ID.test(src.id)) fail(file, `id must match ${ID}`);
  if (typeof src.label !== 'string' || !src.label.trim()) fail(file, 'label is required');
  const t = src.terms;
  if (!t || typeof t !== 'object') fail(file, 'terms is required');
  if (typeof t.termsUrl !== 'string' || !/^https:\/\//.test(t.termsUrl)) fail(file, 'terms.termsUrl must be an https URL');
  if (typeof t.keyRequired !== 'boolean') fail(file, 'terms.keyRequired must be a boolean');
  if (!(t.retentionDays === null || (Number.isInteger(t.retentionDays) && t.retentionDays > 0))) fail(file, 'terms.retentionDays must be null or a positive integer');
  if (typeof t.derivedMetricsAllowed !== 'boolean') fail(file, 'terms.derivedMetricsAllowed must be a boolean');
  if (!(t.checkedOn === null || /^\d{4}-\d{2}-\d{2}$/.test(String(t.checkedOn)))) fail(file, 'terms.checkedOn must be null or YYYY-MM-DD');
  if (t.attribution !== undefined && typeof t.attribution !== 'string') fail(file, 'terms.attribution must be a string');
  if (!Array.isArray(src.hosts) || !src.hosts.length || !src.hosts.every((h) => typeof h === 'string' && HOST.test(h))) fail(file, 'hosts must be a non-empty list of lowercase host names');
  if (src.envKeys !== undefined && !(Array.isArray(src.envKeys) && src.envKeys.every((k) => /^[A-Z][A-Z0-9_]*$/.test(k)))) fail(file, 'envKeys must be a list of ENV_NAMES');
  if (typeof src.limits !== 'function' && typeof src.limits !== 'object') fail(file, 'limits is required');
  checkLimits(limitsFor(src, {}), file);
  if (typeof src.limits === 'function') checkLimits(limitsFor(src, Object.fromEntries((src.envKeys || []).map((k) => [k, 'x']))), file);
  if (typeof src.ready !== 'function') fail(file, 'ready() is required');
  if (typeof src.search !== 'function') fail(file, 'search() is required');
  return src;
}

// Loads every sources/*.js file except those starting with "_". Adding a source means adding one file.
function loadSources(dir) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && !f.startsWith('_')).sort();
  const list = [];
  const byId = new Map();
  for (const f of files) {
    const src = validateSource(require(path.resolve(dir, f)), f);
    if (byId.has(src.id)) fail(f, `duplicate id "${src.id}"`);
    byId.set(src.id, src);
    list.push(src);
  }
  return { list, byId };
}

function registryOf(sources) {
  const list = sources.map((s) => validateSource(s));
  const byId = new Map();
  for (const s of list) {
    if (byId.has(s.id)) throw new Error(`duplicate id "${s.id}"`);
    byId.set(s.id, s);
  }
  return { list, byId };
}

module.exports = { loadSources, validateSource, registryOf, limitsFor, canDerive };
