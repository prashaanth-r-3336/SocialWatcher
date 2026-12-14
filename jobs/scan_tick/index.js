'use strict';

// Catalyst job function: one scheduled pass over every brand (see core/tick.js). Safe to run again at any time.
const path = require('node:path');
const catalyst = require('zcatalyst-sdk-node');
const { loadSources } = require('../../core/registry');
const { runTick, sourceEnv } = require('../../core/tick');
const { createDatastore } = require('../../store/datastore');
const { createDurableQuota } = require('../../store/durable-quota');
const { purgeRateLimit } = require('../../store/durable-limit');
const { dbFromApp } = require('../../app/catalyst');

const sources = loadSources(path.join(__dirname, '..', '..', 'sources'));

module.exports = async (jobData, context) => {
  try {
    const db = dbFromApp(catalyst.initialize(context, { scope: 'admin' }));
    const summary = await runTick({
      store: createDatastore({ db }), sources, quota: createDurableQuota({ db }),
      env: sourceEnv(sources, process.env), log: (m) => console.log(m),
    });
    try { summary.rate_rows_purged = await purgeRateLimit({ db }); } catch { summary.errors.push('rate_limit_purge'); }
    console.log(JSON.stringify({ scan_tick: summary }));
    context.closeWithSuccess();
  } catch (err) {
    console.error('scan_tick error:', err && err.message);
    context.closeWithFailure();
  }
};
