// #352 criteria tests 1-6 — they need the REAL host (store.ts imports directory modules only scripts/.r2-register.mjs resolves), so they live in
// scripts/workspace-cleanup.real-host.rig.ts and run here in a child under that loader. Each test below asserts ITS subtest passed (a missing / failing one reads as red).
// Criterion 7 = scripts/workspace-cleanup-mutants.mjs (`pnpm run test:workspace-cleanup-mutants`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const child = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', '--test', '--test-reporter=tap', '--test-force-exit', 'scripts/workspace-cleanup.real-host.rig.ts'], {
  cwd: ROOT, encoding: 'utf8', timeout: 240_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined, ORCHESTRA_SESSION_KEY: '', ORCHESTRA_WS_ID: '', ORCHESTRA_SOCK: '' }, // a child `--test` under a runner would inherit NODE_TEST_CONTEXT and print no TAP
});
const passed = (name: string): boolean => child.stdout.split('\n').some((l) => /^ok \d+ - /.test(l) && l.replace(/^ok \d+ - /, '') === name);

for (const name of [
  '1. clean at 7 days: worktree gone, local branches still there, no stale worktree entry; at 6 days: kept',
  '2. a squash-merged branch whose remote was deleted does not block',
  '3. a dirty file, a dirty nested file, a detached commit, an unpushed commit or a stash in a nested clone, a git error: each keeps the workspace, with its reason',
  '4. changes only in host-generated files do not block',
  '5. a workspace the human created is never a candidate',
  '6. an unarchive during the sweep wins over the deletion',
  'rule: a Pause freezes the deletion',
  'rule: the check is made at the instant of deletion: a file written after the delete began keeps the workspace',
  'rule: what the repository\'s archive script leaves behind is checked too: the directory goes only after a last look',
  'rule: a worker released by its Congé is deleted 7 days later, and a dispatch not yet carried out wins',
  'rule: the dry run lists what would be deleted and what is kept, changes nothing, and never lists a live or sandbox workspace',
  'rule: a no-agent Boucle workspace an agent spawned is a candidate',
  'rule: a workspace whose directory is gone is kept, with the reason',
  'rule: an unarchive that arrives while the directory is already being removed is refused',
  'rule: the host runs the first pass 5 minutes after it starts, not before',
  'rule: one at a time: each delete ends before the next begins, and a second sweep does not overlap',
  'rule: a workspace with no repository is kept while it holds a file',
  'rule: a directory another workspace also uses is kept',
]) {
  test(name, () => {
    assert.ok(passed(name), `subtest passed in the real-host run (exit ${child.status})\n${child.stdout.slice(-4000)}\n${child.stderr.slice(-2000)}`);
    assert.equal(child.status, 0, `real-host rig exit ${child.status}`);
  });
}
