// #1154 — the time budget of `pnpm run check:repo`, on the computer it is claimed for (LOCAL_ONLY: a hosted runner's speed says nothing about it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('#1154 (4) `pnpm run check:repo` is green on this tree and ends in under 90 s', () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // the nested runner reports as itself
  const t0 = Date.now();
  const r = spawnSync('pnpm', ['run', 'check:repo'], { cwd: fileURLToPath(new URL('..', import.meta.url)), env, encoding: 'utf8', timeout: 180_000, maxBuffer: 32 * 1024 * 1024 });
  const seconds = (Date.now() - t0) / 1000;
  console.log(`check:repo: ${seconds.toFixed(1)} s\n${r.stdout.split('\n').slice(-15).join('\n')}`);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`.slice(-4000));
  assert.ok(seconds < 90, `${seconds.toFixed(1)} s`);
});
