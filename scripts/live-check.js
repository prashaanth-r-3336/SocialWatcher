#!/usr/bin/env node
'use strict';

// One real, read-only search per source, to prove the module works against the live API.
// Usage: node scripts/live-check.js [sourceId] [term]
// Reads GITHUB_TOKEN and YOUTUBE_API_KEY from the environment when set. Prints titles and links only.
const path = require('node:path');
const { loadSources } = require('../core/registry');
const { runScan } = require('../core/runner');
const { createQuota } = require('../core/quota');
const { createMemoryStore } = require('../store/memory');

(async () => {
  const only = process.argv[2];
  const term = process.argv[3] || 'Zoho Catalyst';
  const sources = loadSources(path.join(__dirname, '..', 'sources'));
  const store = createMemoryStore();
  const quota = createQuota();
  const env = { GITHUB_TOKEN: process.env.GITHUB_TOKEN, YOUTUBE_API_KEY: process.env.YOUTUBE_API_KEY };
  for (const src of sources.list) {
    if (only && src.id !== only) continue;
    const brand = { brand_id: 'b1', terms: [term], enabled_sources: [src.id] };
    const [run] = await runScan({ sources, store, quota, tenantId: 't1', brand, env, maxPages: 1 });
    console.log(`${src.id}: ${run.status}${run.error ? ` (${run.error})` : ''}, requests ${run.requests}, found ${run.items_found}, rejected ${run.rejected}`);
  }
  const items = await store.listItems('t1', 'b1', { limit: 5 });
  for (const i of items) console.log(`  [${i.source}] ${i.title.slice(0, 80)}  ${i.url}`);
})().catch((e) => { console.error('live-check failed:', e && e.code ? e.code : e.message); process.exit(1); });
