'use strict';

// CSV for a spreadsheet. Item text comes from strangers, and a cell that starts with = + - @ (or a tab or return) is run as a
// formula by Excel and Sheets, so such cells get a leading apostrophe. Every cell is quoted; quotes are doubled.
const COLUMNS = [
  ['source', (r) => r.source], ['published_at', (r) => r.published_at], ['first_seen', (r) => r.first_seen],
  ['title', (r) => r.title], ['author', (r) => r.author], ['url', (r) => r.url], ['link', (r) => r.link],
  ['snippet', (r) => r.snippet], ['metrics', (r) => (r.metrics && Object.keys(r.metrics).length ? JSON.stringify(r.metrics) : '')],
];

function cell(v) {
  let s = v === undefined || v === null ? '' : String(v).replace(/\r\n?/g, '\n');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

function toCsv(rows) {
  const lines = [COLUMNS.map(([h]) => h).join(',')];
  for (const r of rows) lines.push(COLUMNS.map(([, f]) => cell(f(r))).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`; // the byte-order mark lets Excel read UTF-8
}

module.exports = { toCsv, cell };
