'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { registryOf } = require('../core/registry');

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}

// A fetch stand-in that records every call: handler(url, init, callNumber) returns a Response.
function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls.length);
  };
  fn.calls = calls;
  return fn;
}

// A valid source with sensible defaults; override anything.
function makeSource(over = {}) {
  return {
    id: 'fake',
    label: 'Fake',
    terms: { termsUrl: 'https://example.com/terms', keyRequired: false, retentionDays: null, derivedMetricsAllowed: true, checkedOn: '2026-12-10' },
    hosts: ['api.example.com'],
    envKeys: [],
    limits: { perMinute: 100, perDay: null },
    ready: () => ({ ok: true, missing: [] }),
    search: async () => ({ items: [], next: null }),
    ...over,
  };
}

const item = (id, over = {}) => ({ external_id: String(id), url: `https://example.com/p/${id}`, title: `Post ${id}`, snippet: 'text', author: 'a', published_at: '2026-12-01T00:00:00Z', kind: 'post', ...over });

module.exports = { fixture, jsonResponse, fakeFetch, makeSource, registryOf, item };
