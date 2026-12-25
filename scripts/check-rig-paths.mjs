#!/usr/bin/env node
// #1154 — the generated rig paths of .github/ci-rigs.json match the tree (the CI refuses a PR otherwise). `check:repo` runs this instead of the slower ci-paths.test.ts.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', fileURLToPath(new URL('./ci/rigs.mjs', import.meta.url)), 'paths', '--check'], { stdio: 'inherit' });
process.exit(r.status ?? 1);
