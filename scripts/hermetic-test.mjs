#!/usr/bin/env node
// Runs `node --test --experimental-strip-types <args>` with the live agent identity scrubbed (CI has none): every ORCHESTRA_* but the opt-in ORCHESTRA_TEST_CLI is dropped, autostart off.
import { spawnSync } from 'node:child_process';

const KEEP = new Set(['ORCHESTRA_TEST_CLI']);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('ORCHESTRA_') || KEEP.has(k)));
env.ORCHESTRA_NO_AUTOSTART = '1';
const r = spawnSync(process.execPath, ['--test', '--experimental-strip-types', ...process.argv.slice(2)], { env, stdio: 'inherit' });
process.exit(r.status ?? (r.signal ? 1 : 0));
