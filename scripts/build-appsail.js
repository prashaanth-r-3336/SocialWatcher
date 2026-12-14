'use strict';

// Packages the app for AppSail into appsail-build/ (ignored by git): the code folders it needs, plus a package.json and app-config.json.
// Prints the absolute build path, which `catalyst deploy appsail --build-path` needs.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'appsail-build');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
for (const dir of ['app', 'core', 'sources', 'store']) fs.cpSync(path.join(root, dir), path.join(out, dir), { recursive: true });

fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify({
  name: 'socialwatcher-appsail', version: '0.1.0', private: true,
  dependencies: { 'zcatalyst-sdk-node': '3.4.0' },
}, null, 2));
fs.copyFileSync(path.join(__dirname, 'locks', 'appsail.package-lock.json'), path.join(out, 'package-lock.json')); // exact dependency tree, reviewed and committed
fs.writeFileSync(path.join(out, 'app-config.json'), JSON.stringify({
  command: 'node app/server.js', build_path: '.', stack: 'node20', memory: 256,
  // The ZAID (project app id) differs per environment: give it at build time, e.g. SW_ZAID=<id> node scripts/build-appsail.js
  env_variables: /^[0-9]{6,20}$/.test(process.env.SW_ZAID || '') ? { SW_ZAID: process.env.SW_ZAID } : {}, catalyst_auth: true, login_redirect: '/',
}, null, 2));
console.log(out);
