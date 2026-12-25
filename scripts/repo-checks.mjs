#!/usr/bin/env node
// #1154 — `pnpm run check:repo`: the fast repo-wide checks (scripts/repo-checks.json), every red with its file. `orchestra fanout check` runs it (.orchestra/pre-nomination-checks.json `repoChecks`).
//   node scripts/repo-checks.mjs [--root <repo>]   → exit 0 all green · 1 a red or a skipped test
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readList } from './lib/repo-scan.mjs';

const rootArg = process.argv.indexOf('--root');
const root = rootArg > 0 ? path.resolve(process.argv[rootArg + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const started = Date.now();
const list = readList(root);
// ALL_TESTS: this set runs as a whole, whatever the branch changed. CI_JUNIT_FILE stays the suite's.
const { CI_JUNIT_FILE: _junit, NODE_TEST_CONTEXT: _ctx, ...env } = { ...process.env, ALL_TESTS: '1' };
const reds = [];
// Capped: several members run this at once, each in a memory-capped scope.
const concurrency = Math.max(2, Math.min(6, os.availableParallelism() - 1));
const present = (f) => fs.existsSync(path.join(root, f)) || (reds.push(`RED ${f} — listed in scripts/repo-checks.json but the file does not exist`), false);

const run = (args) => new Promise((resolve) => {
  const p = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { err += d; });
  p.on('close', (code, signal) => resolve({ code: code ?? (signal ? 1 : 0), out, err }));
});
const tail = (s, n = 25) => s.trimEnd().split('\n').slice(-n).join('\n');

const checks = list.checks.filter(present);
const tests = list.tests.filter(present);
const skipsAllowed = (() => { try { return new Set(JSON.parse(fs.readFileSync(path.join(root, '.github/ci-skips.json'), 'utf8')).skips.map((s) => s.name.replace(/\\/g, ''))); } catch { return new Set(); } })();

const checkRuns = Promise.all(checks.map(async (f) => {
  const r = await run(['--experimental-strip-types', '--no-warnings', f]);
  if (r.code !== 0) reds.push(`RED ${f} — exit ${r.code}\n${tail(`${r.out}${r.err}`)}`);
}));

let passed = 0;
const runTests = async (files, parallel) => {
  if (!files.length) return;
  const r = await run(['scripts/hermetic-test.mjs', `--test-concurrency=${parallel}`, '--test-timeout=150000', '--test-reporter=./scripts/repo-checks-reporter.mjs', '--test-reporter-destination=stdout', ...files]);
  let named = 0;
  for (const line of r.out.split('\n')) {
    const [kind, file, name, message] = line.split('\t');
    if (kind === 'RED') { named++; reds.push(`RED ${file} — ${name}: ${message}`); }
    else if (kind === 'SKIP' && !skipsAllowed.has(name)) reds.push(`RED ${file} — skipped, so nothing was checked: ${name}`);
    else if (kind === 'PASS') passed += Number(file);
  }
  if (r.code !== 0 && !named) reds.push(`RED scripts/hermetic-test.mjs — the test run exited ${r.code} and named no test\n${tail(`${r.out}${r.err}`)}`);
};
// node --test orders its files by name: the slowest ones get their own run, so none of them starts last.
const first = tests.filter((t) => (list.startFirst ?? []).includes(t));
const testRun = Promise.all([runTests(first, Math.max(1, first.length)), runTests(tests.filter((t) => !first.includes(t)), concurrency)]);

await Promise.all([checkRuns, testRun]);
const seconds = ((Date.now() - started) / 1000).toFixed(1);
if (reds.length) console.log(reds.sort().join('\n'));
console.log(`check:repo: ${reds.length ? `${reds.length} red` : 'green'} — ${checks.length} check script(s), ${tests.length} test file(s), ${passed} test(s) passed, ${seconds} s`);
if (reds.length) console.log('Rerun ONE red test alone: ALL_TESTS=1 node scripts/hermetic-test.mjs --test-name-pattern="<name>" <file>');
// LAST: `fanout check` keeps only the tail of the output, so every red file is named again on one line.
if (reds.length) console.log(`red files: ${[...new Set(reds.map((r) => r.split(' ')[1]))].join(' ')}`);
process.exit(reds.length ? 1 : 0);
