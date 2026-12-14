'use strict';

const http = require('node:http');
const path = require('node:path');
const { loadSources } = require('../core/registry');
const { createApp } = require('./router');
const { sourceEnv } = require('../core/tick');
const { identify, openStore, openWriteLimiter } = require('./catalyst');

const sources = loadSources(path.join(__dirname, '..', 'sources'));
// Sources see only the keys they declare; pass just those from the environment.
const env = sourceEnv(sources, process.env);

const handle = createApp({ identify, openStore, openWriteLimiter, sources, env, zaid: /^[0-9]{6,20}$/.test(process.env.SW_ZAID || '') ? process.env.SW_ZAID : null, log: (m) => console.log(m) });
const port = Number(process.env.X_ZOHO_CATALYST_LISTEN_PORT) || 9000;
const server = http.createServer(handle);
server.requestTimeout = 60000;
server.listen(port, () => console.log(`socialwatcher listening on ${port}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
