// #462 — the app hosts nothing: the gate script on the real tree (CLEAN) and its own negative controls (each injection reads DIRTY).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verdict, selfTest, scan } from '../../scripts/check-no-app-host.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('no host start call is reachable from the app role (static closure of index.ts, the daemon module loaded by one guarded dynamic import)', () => {
  const v = verdict(ROOT);
  assert.deepEqual(v.problems, []);
  assert.deepEqual(v.hits, []);
  assert.equal(v.clean, true);
});

test('MUST-FAIL arm: the scan reaches host-services from the daemon entry and bites on each injected offence', () => {
  assert.ok(scan(ROOT, 'src/main/hostd.ts').files.includes('src/main/host-services.ts'), 'the daemon entry reaches the host start list (the scan sees imports)');
  assert.deepEqual(selfTest(ROOT), [], 'every injection into a throwaway copy reads DIRTY');
});
