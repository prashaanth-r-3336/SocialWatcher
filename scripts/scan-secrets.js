#!/usr/bin/env node
'use strict';

// Looks for secrets in every file git would commit. Prints file, line and rule name, never the matched text.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const RULES = [
  ['zoho refresh/access token', /\b1000\.[0-9a-f]{32}\.[0-9a-f]{32}\b/],
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['github token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['google api key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['slack token', /\bxox[abprs]-[0-9A-Za-z-]{10,}/],
  ['aws access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['assigned secret', /\b(secret|token|password|passwd|api[_-]?key)\b["']?\s*[:=]\s*["'][A-Za-z0-9_\-./+=]{20,}["']/i],
];

function scanText(text) {
  const hits = [];
  text.split('\n').forEach((line, i) => {
    for (const [rule, re] of RULES) if (re.test(line)) hits.push({ line: i + 1, rule });
  });
  return hits;
}

function listFiles(root) {
  try {
    const out = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8' });
    return out.split('\0').filter(Boolean);
  } catch {
    return [];
  }
}

function scanRepo(root) {
  const findings = [];
  for (const rel of listFiles(root)) {
    const file = path.join(root, rel);
    let stat;
    try { stat = fs.statSync(file); } catch { continue; }
    if (!stat.isFile() || stat.size > 1000000) continue;
    const buf = fs.readFileSync(file);
    if (buf.includes(0)) continue; // binary
    for (const h of scanText(buf.toString('utf8'))) findings.push({ file: rel, ...h });
  }
  return findings;
}

if (require.main === module) {
  const findings = scanRepo(path.resolve(__dirname, '..'));
  if (!findings.length) {
    console.log('scan-secrets: clean');
  } else {
    for (const f of findings) console.log(`${f.file}:${f.line}  ${f.rule}`);
    console.log(`scan-secrets: ${findings.length} finding(s)`);
    process.exit(1);
  }
}

module.exports = { scanText, scanRepo };
