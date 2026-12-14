'use strict';

// Builds a clean copy of the repository for publishing: only tracked files, one commit, a neutral author, no history.
// Usage: node scripts/export-public.js /path/to/new-empty-folder
// It never pushes and never changes this repository. It then runs the tests and the secret scan inside the copy and checks
// that no commit in the copy carries a personal name or email address. Pushing the copy is a separate, deliberate step.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const dest = process.argv[2] && path.resolve(process.argv[2]);
if (!dest) { console.error('usage: node scripts/export-public.js <new-empty-folder>'); process.exit(2); }
if (fs.existsSync(dest) && fs.readdirSync(dest).length) { console.error('refusing: the folder is not empty'); process.exit(2); }
if (dest === root || dest.startsWith(root + path.sep)) { console.error('refusing: choose a folder outside this repository'); process.exit(2); }

const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const files = run('git', ['ls-files', '-z'], root).split('\0').filter(Boolean);
fs.mkdirSync(dest, { recursive: true });
for (const f of files) {
  const to = path.join(dest, f);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(path.join(root, f), to);
}
run('git', ['init', '-q', '-b', 'main'], dest);
const env = { ...process.env, GIT_AUTHOR_NAME: 'SocialWatcher contributors', GIT_AUTHOR_EMAIL: 'noreply@example.com', GIT_COMMITTER_NAME: 'SocialWatcher contributors', GIT_COMMITTER_EMAIL: 'noreply@example.com' };
const git = (...a) => execFileSync('git', a, { cwd: dest, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
git('add', '-A');
git('commit', '-q', '-m', 'Initial public release');

const log = git('log', '--format=%an <%ae> | %cn <%ce>').trim().split('\n');
const bad = log.filter((l) => !/^SocialWatcher contributors <noreply@example\.com> \| SocialWatcher contributors <noreply@example\.com>$/.test(l));
if (bad.length) { console.error('commit identity check failed'); process.exit(1); }
execFileSync('node', ['--test'], { cwd: dest, stdio: 'ignore' }); // throws if a test fails, including the name scan
execFileSync('node', ['scripts/scan-secrets.js'], { cwd: dest, stdio: 'ignore' });
console.log(`ok: ${files.length} files, 1 commit, neutral author, tests and secret scan pass in ${dest}`);
