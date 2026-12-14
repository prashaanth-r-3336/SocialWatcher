'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { scanText, scanRepo } = require('../scripts/scan-secrets');

const ROOT = path.join(__dirname, '..');

// Words that must never appear in this repository. They are built from pieces so this file does not contain them.
const j = (...p) => p.join('');
const DENY = [
  j('va', 'fc'), j('vij', 'ay'), j('anto', 'ny'), j('rain', 'fall'), j('good', '-devil'), j('meiya', 'zhagan'),
  j('zoho', 'test.com'), j('zoho', 'corp'), j('zrepos', 'itory'),
  j('pra', 'sh'), j('5004', '8695651'), j('appsonc', 'atalyst'),
];

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

// Files git would publish: tracked, plus new files that are not ignored. Local pointers like .catalystrc are ignored and may hold ids.
function publishable() {
  try {
    const out = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], { cwd: ROOT, encoding: 'utf8' });
    return out.split('\0').filter(Boolean).map((f) => path.join(ROOT, f)).filter((f) => fs.existsSync(f));
  } catch { return walk(ROOT); } // not a git checkout: scan everything
}

test('no customer, personal or internal names anywhere in the repository', () => {
  const hits = [];
  for (const f of publishable()) {
    if (/\.(png|jpg|gif|ico|zip)$/i.test(f)) continue;
    const text = fs.readFileSync(f, 'utf8').toLowerCase();
    for (const w of DENY) if (text.includes(w)) hits.push(`${path.relative(ROOT, f)}: ${w.length} chars`);
  }
  assert.deepEqual(hits, []);
});

test('secret scanner finds planted secrets without printing them, and the repo is clean', () => {
  const planted = [
    j('gh', 'p_', 'a'.repeat(36)),
    j('AI', 'za', 'b'.repeat(35)),
    j('1000.', 'c'.repeat(32), '.', 'd'.repeat(32)),
    `const apiKey = "${'e'.repeat(24)}";`,
    j('-----BEGIN ', 'RSA PRIVATE KEY-----'),
  ];
  for (const p of planted) assert.equal(scanText(p).length, 1, 'rule missed a planted secret');
  assert.deepEqual(scanText('const apiKey = process.env.KEY; // nothing here'), []);
  assert.deepEqual(scanRepo(ROOT), []);
});

test('every source records where its terms are and when they were read', () => {
  const dir = path.join(ROOT, 'sources');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js') && !x.startsWith('_'))) {
    const src = require(path.join(dir, f));
    assert.match(src.terms.termsUrl, /^https:\/\//, f);
    assert.ok(src.terms.checkedOn === null || /^\d{4}-\d{2}-\d{2}$/.test(src.terms.checkedOn), f);
  }
});
