// #1154 — `pnpm run check:repo`: one command for the fast repo-wide checks, its list (scripts/repo-checks.json) and the loop implementer's role line about it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOOK_ROLE_GUARD_CMD, ROLE_GUARD_SCRIPT, ROLE_SENTINEL_FILE } from './role-guard.ts';
import { FANOUT_ROLE_FILES } from './fanout-role-files.ts';
import { declaredRepoChecks, outputTail, CHECKS_FILE } from './fanout-checks.ts';
// @ts-expect-error — plain .mjs script lib
import { inventory, listProblems, readList } from '../../scripts/lib/repo-scan.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf8');
const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };

const scratch = (t: { after: (fn: () => void) => void }, prefix: string): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};
const put = (dir: string, files: Record<string, string>): void => {
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); }
};
const git = (dir: string, ...a: string[]): void => { execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, stdio: 'ignore' }); };

test('#1154 (1) `pnpm run check:repo` runs every listed check, prints each red with its file, and runs in an agent session', (t) => {
  // a repo wired as this one: the same package script, runner, reporter and test wrapper; its checks are two red and two green ones
  const dir = scratch(t, 'repo-checks-run-');
  for (const f of ['scripts/repo-checks.mjs', 'scripts/repo-checks-reporter.mjs', 'scripts/lib/repo-scan.mjs', 'scripts/hermetic-test.mjs', 'scripts/touched-tests-guard.mjs', 'scripts/full-suite-guard.mjs']) put(dir, { [f]: read(f) });
  const green = "import { test } from 'node:test';\ntest('green', () => {});\n";
  put(dir, {
    'package.json': JSON.stringify({ name: 'fixture', type: 'module', scripts: { 'build:cli': 'node -e 0', 'check:repo': pkg.scripts['check:repo'] } }),
    'scripts/check-good.mjs': 'process.exit(0);\n',
    'scripts/check-bad.mjs': "console.error('DIRTY src/offender.ts:3: a second reader');\nfor (let i = 0; i < 22; i++) console.error(`  at line ${i}`);\nprocess.exit(1);\n",
    'src/good.test.mjs': green,
    'src/bad.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('the pin', () => assert.fail('the source pin moved'));\n",
    'src/skips.test.mjs': "import { test } from 'node:test';\ntest('needs a build', { skip: 'not built' }, () => {});\n",
    'scripts/repo-checks.json': JSON.stringify({ checks: ['scripts/check-good.mjs', 'scripts/check-bad.mjs'], tests: ['src/good.test.mjs', 'src/bad.test.mjs', 'src/skips.test.mjs', 'src/gone.test.mjs'], excluded: {} }),
  });
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', 'x'); git(dir, 'update-ref', 'refs/remotes/origin/master', 'HEAD'); // origin/master = HEAD: « nothing touched », the guard's refusal case
  const env: Record<string, string | undefined> = { ...process.env, ORCHESTRA_WS_ID: 'agent-1' };
  delete env.CI; delete env.GITHUB_ACTIONS; delete env.ALL_TESTS; delete env.FULL_SUITE;
  const r = spawnSync('pnpm', ['run', 'check:repo'], { cwd: dir, env, encoding: 'utf8', timeout: 80_000 });
  const out = `${r.stdout}${r.stderr}`;
  assert.equal(r.status, 1, out);
  assert.doesNotMatch(out, /Refused|Full suite refused|Mutant rig refused/);
  assert.match(out, /RED scripts\/check-bad\.mjs — exit 1\nDIRTY src\/offender\.ts:3/);
  assert.match(out, /RED src\/bad\.test\.mjs — the pin: the source pin moved/);
  assert.match(out, /RED src\/skips\.test\.mjs — skipped, so nothing was checked: needs a build/);
  assert.match(out, /RED src\/gone\.test\.mjs — listed in scripts\/repo-checks\.json but the file does not exist/);
  assert.doesNotMatch(out, /RED (src\/good|scripts\/check-good)/);
  assert.match(out, /check:repo: 4 red — 2 check script\(s\), 3 test file\(s\), 1 test\(s\) passed, [\d.]+ s/);
  const kept = outputTail(r.stdout); // what `fanout check` records and a refusal shows: the last lines only
  for (const f of ['scripts/check-bad.mjs', 'src/bad.test.mjs', 'src/skips.test.mjs', 'src/gone.test.mjs']) assert.ok(kept.includes(f), `${f} is cut from the tail:\n${kept}`);
});

test('#1154 (1) `pnpm run check:repo` is refused by no agent-session guard (mutant guard hook, fleet role guard, no pre-script)', (t) => {
  const command = 'pnpm run check:repo';
  assert.ok(pkg.scripts['check:repo'], 'the package script exists');
  assert.equal(pkg.scripts['precheck:repo'], undefined, 'no pre-script (the full-suite guard is one)');
  const hook = (JSON.parse(read('.claude/settings.json')) as { hooks: { PreToolUse: Array<{ hooks: Array<{ command: string }> }> } }).hooks.PreToolUse.flatMap((h) => h.hooks.map((x) => x.command));
  const w = scratch(t, 'repo-checks-guard-');
  put(w, { '.orchestra/role-guard.sh': ROLE_GUARD_SCRIPT });
  const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: root });
  for (const h of hook) assert.equal(spawnSync('sh', ['-c', h], { input, env: { ...process.env, ORCHESTRA_WORKTREE: root }, encoding: 'utf8' }).status, 0, `committed hook refused: ${h}`);
  for (const role of ['implementer', 'reviewer']) {
    put(w, { [`.orchestra/${ROLE_SENTINEL_FILE}`]: role });
    const r = spawnSync('bash', ['-c', HOOK_ROLE_GUARD_CMD], { input, env: { PATH: process.env.PATH, HOME: w, ORCHESTRA_WS_ID: 'ws-1', ORCHESTRA_WORKTREE: w }, encoding: 'utf8' });
    assert.equal(r.status, 0, `role guard (${role}): ${r.stderr}${r.stdout}`);
    assert.doesNotMatch(r.stdout, /deny/);
  }
});

test('#1154 (2) the list holds the checks that were red on #1145, and this repo declares the command `fanout check` runs', () => {
  const list = readList(root) as { checks: string[]; tests: string[] };
  for (const f of ['src/main/bus-run-close.test.ts', 'src/main/fanout-acceptance-wiring.test.ts', 'src/main/host-split.test.ts', 'src/shared/ci-rigs.test.ts', 'src/main/bus-single-migrator.test.ts']) assert.ok(list.tests.includes(f), `${f} is not run by check:repo`);
  assert.ok(list.checks.includes('scripts/check-bus-single-migrator.mjs'));
  assert.ok(list.tests.includes('src/shared/repo-checks.test.ts'), 'the guard of the list runs before a push too');
  assert.equal(declaredRepoChecks(read(CHECKS_FILE))?.run, 'pnpm run check:repo');
});

test('#1154 (3) every scripts/check-*.mjs and every test that scans the sources is listed or excluded with a reason', () => {
  const found = inventory(root) as { checks: string[]; tests: string[] };
  assert.ok(found.checks.length >= 9 && found.tests.length > 200, `the scan looks blind: ${found.checks.length} checks, ${found.tests.length} tests`);
  assert.deepEqual(listProblems(readList(root), root, found), []);
});

test('#1154 (3) must-FAIL: a new source-scanning test or check script in neither list, and an exclusion with no reason, are reported', (t) => {
  const dir = scratch(t, 'repo-checks-scan-');
  git(dir, 'init', '-q');
  put(dir, { 'src/main/index.ts': 'export {};\n', 'scripts/check-old.mjs': '\n', 'scripts/repo-checks.json': JSON.stringify({ checks: ['scripts/check-old.mjs'], tests: [], excluded: {} }) });
  git(dir, 'add', '-A');
  assert.deepEqual(listProblems(readList(dir), dir), []);
  put(dir, { // not committed yet: a new file is seen before it is added
    'scripts/check-new.mjs': '\n',
    'src/main/pin.test.ts': "const src = fs.readFileSync(path.join(import.meta.dirname, 'index.ts'), 'utf8');\n",
    'src/main/walk.test.ts': "for (const f of fs.readdirSync(path.join(ROOT, 'src'))) {}\n",
    'src/main/pieces.test.ts': "const src = fs.readFileSync(path.join(here, '..', 'main', 'index.ts'), 'utf8');\n",
    'src/main/parent.test.ts': "const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');\nfs.readdirSync(SRC);\n",
    'src/main/pure.test.ts': "import { x } from './index.ts';\nfs.writeFileSync(path.join(tmp, 'data.json'), '{}');\n",
  });
  const problems = listProblems(readList(dir), dir) as string[];
  assert.deepEqual(problems.map((p) => p.split(':')[0]).sort(), ['scripts/check-new.mjs', 'src/main/parent.test.ts', 'src/main/pieces.test.ts', 'src/main/pin.test.ts', 'src/main/walk.test.ts']);
  const list = { checks: ['scripts/check-old.mjs', 'scripts/check-new.mjs'], tests: ['src/main/pin.test.ts', 'src/main/pieces.test.ts', 'src/main/parent.test.ts'], excluded: { 'src/main/walk.test.ts': ' ' } };
  assert.deepEqual(listProblems(list, dir), ['src/main/walk.test.ts: excluded with no reason']);
});

test('#1154 (7) the loop implementer\'s installed role text names the command and says to rerun one failing test alone', () => {
  const role = FANOUT_ROLE_FILES.find((f) => f.role === 'implementer')!.render({ seatRecords: 'on' }, true);
  const line = role.split('\n').find((l) => l.includes('orchestra fanout check <ticket> --head <sha>'));
  assert.ok(line, 'the command is named');
  assert.match(line, /repoChecks.*nominate.*status <ticket> fixed.*Rerun a red test alone, not its whole rig\./);
});
