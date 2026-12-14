'use strict';

// Packages the scheduled job as functions/scan_tick/ (ignored by git): the code folders it needs plus the
// function config and package.json. Deploy with: catalyst deploy --only functions:scan_tick -ni
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'functions', 'scan_tick');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
for (const dir of ['app', 'core', 'sources', 'store', 'jobs']) fs.cpSync(path.join(root, dir), path.join(out, dir), { recursive: true });
fs.writeFileSync(path.join(out, 'index.js'), "'use strict';\nmodule.exports = require('./jobs/scan_tick');\n");
fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify({
  name: 'scan_tick', version: '0.1.0', private: true, main: 'index.js',
  dependencies: { 'zcatalyst-sdk-node': '3.4.0' },
}, null, 2));
fs.copyFileSync(path.join(__dirname, 'locks', 'scan_tick.package-lock.json'), path.join(out, 'package-lock.json')); // exact dependency tree, reviewed and committed
fs.writeFileSync(path.join(out, 'catalyst-config.json'), JSON.stringify({
  deployment: { name: 'scan_tick', type: 'job', stack: 'node20', memory: 512 },
  execution: { main: 'index.js' },
}, null, 2));
console.log(out);
