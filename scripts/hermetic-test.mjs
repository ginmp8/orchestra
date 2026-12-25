#!/usr/bin/env node
// Runs `node --test --experimental-strip-types <args>` with the live agent identity scrubbed (CI has none): every ORCHESTRA_* but the opt-in ORCHESTRA_TEST_CLI is dropped, autostart off.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { refuseUntouched } from './touched-tests-guard.mjs';

const refusal = refuseUntouched(process.argv.slice(2), { env: process.env, root: fileURLToPath(new URL('..', import.meta.url)), cwd: process.cwd() });
if (refusal) { console.error(refusal); process.exit(1); }

const KEEP = new Set(['ORCHESTRA_TEST_CLI']);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('ORCHESTRA_') || KEEP.has(k)));
env.ORCHESTRA_NO_AUTOSTART = '1';
// Unset, every store falls back to the owner's REAL Orchestra home: a test erased the live Slack écoutes there (2026-12-25).
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orchestra-test-home-'));
env.ORCHESTRA_HOME = home;
// #929: CI_JUNIT_FILE = also write the run as JUnit XML (one testcase per test, with its file) next to the unchanged TAP on stdout — the fanout loop reads it from the run's artifact.
const junit = process.env.CI_JUNIT_FILE ? ['--test-reporter=tap', '--test-reporter-destination=stdout', `--test-reporter=${new URL('./ci/junit-reporter.mjs', import.meta.url).pathname}`, `--test-reporter-destination=${process.env.CI_JUNIT_FILE}`] : [];
if (process.env.CI_JUNIT_FILE) fs.mkdirSync(path.dirname(process.env.CI_JUNIT_FILE), { recursive: true });
const r = spawnSync(process.execPath, ['--test', '--experimental-strip-types', ...junit, ...process.argv.slice(2)], { env, stdio: 'inherit' });
fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
process.exit(r.status ?? (r.signal ? 1 : 0));
