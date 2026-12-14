'use strict';

// The only file that touches the Catalyst SDK. Everything else takes identity and storage as arguments.
const catalyst = require('zcatalyst-sdk-node');
const { createDatastore } = require('../store/datastore');
const { createZcqlDb } = require('../store/zcql-db');
const { createDurableLimiter } = require('../store/durable-limit');

// Who is signed in. Returns null for a project collaborator or admin: they are not app users, so add the person as an app user.
async function identify(req) {
  const app = catalyst.initialize(req);
  const user = await app.userManagement().getCurrentUser();
  return user && user.email_id ? { email: user.email_id } : null;
}

// The db interface over an admin-scope SDK app. Data Store has no row-level rules, so tenant checks are in our code (see store/zcql-db.js).
function dbFromApp(app) {
  const client = {
    zcql: (sql) => app.zcql().executeZCQLQuery(sql),
    insert: (table, row) => app.datastore().table(table).insertRow(row),
    update: (table, row) => app.datastore().table(table).updateRow(row),
    remove: async (table, ids) => { await app.datastore().table(table).deleteRows(ids); },
  };
  return createZcqlDb(client);
}

function openStore(req) {
  return createDatastore({ db: dbFromApp(catalyst.initialize(req, { scope: 'admin' })) });
}

function openWriteLimiter(req) {
  return createDurableLimiter({ db: dbFromApp(catalyst.initialize(req, { scope: 'admin' })) });
}

module.exports = { identify, openStore, openWriteLimiter, dbFromApp };
