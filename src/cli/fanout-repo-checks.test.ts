// #1154 — the loop's member verbs in a repo that declares repo-wide checks (`repoChecks`): the BUILT `orchestra` against a real bus, a store with a no-agent coordinator and a real git
// repo with a remote. `fanout nominate` / `fanout status <ticket> fixed` are refused until `fanout check` recorded a pass of that head's tree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as bus from '../main/bus.ts';
import { startRun } from '../main/bus-runs.ts';
import { DEFAULT_BUS_SWITCHES } from '../shared/bus-switches.ts';
import { newState, applyTicketPatch, readState, stateFile, updateState } from '../shared/fanout-state.ts';
import { readLoopState } from '../shared/fanout-loop-side.ts';
import { CHECKS_FILE, declaredRepoChecks, ChecksFileError } from '../shared/fanout-checks.ts';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist-electron', 'cli.js');
const needsBuild = { skip: existsSync(CLI) ? false : 'dist-electron/cli.js not built — run `pnpm run build:cli`' };
const LOOP = '11111111-0000-4000-8000-000000000001', IMPL = '22222222-0000-4000-8000-00000000000a';

type Ran = { code: number; stdout: string; stderr: string };
interface World { home: string; repo: string; orchestra: (...a: string[]) => Ran; orchestraIn: (cwd: string, ...a: string[]) => Ran; commit: (files: Record<string, string>, push?: boolean) => string; record: () => unknown }
type After = { after: (fn: () => void) => void };

/** A loop run with one started ticket on branch impl-t2, and the implementer's clone of a repo whose committed checks file is `checksFile` (null = none). */
function world(t: After, checksFile: object | null): World {
  const home = mkdtempSync(path.join(os.tmpdir(), 'repo-checks-home-'));
  const repo = mkdtempSync(path.join(os.tmpdir(), 'repo-checks-repo-'));
  const origin = mkdtempSync(path.join(os.tmpdir(), 'repo-checks-origin-'));
  t.after(() => { for (const d of [home, repo, origin]) rmSync(d, { recursive: true, force: true }); });
  const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = (files: Record<string, string>, push = true): string => {
    for (const [f, c] of Object.entries(files)) { mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); writeFileSync(path.join(repo, f), c); }
    git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'work');
    if (push) git(repo, 'push', '-q', 'origin', 'impl-t2');
    return git(repo, 'rev-parse', 'HEAD');
  };
  git(origin, 'init', '-q', '--bare');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', origin);
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  // the declared command: red while the file RED exists
  writeFileSync(path.join(repo, 'check.sh'), 'if [ -f RED ]; then echo "RED src/x.ts: the pin is broken"; exit 1; fi\n');
  if (checksFile) { mkdirSync(path.join(repo, '.orchestra')); writeFileSync(path.join(repo, CHECKS_FILE), JSON.stringify(checksFile)); }
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'base'); git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'checkout', '-q', '-b', 'impl-t2');
  commit({ 'a.txt': 'two\n' });
  mkdirSync(path.join(home, 'userData', 'orchestra'), { recursive: true });
  writeFileSync(path.join(home, 'userData', 'orchestra', 'store.json'), JSON.stringify({ workspaces: [
    { id: LOOP, name: 'loop', ownsRun: true, noAgent: true }, { id: IMPL, name: 'impl-t2', parentId: LOOP, worktreePath: repo },
  ] }));
  const prev = process.env.ORCHESTRA_HOME;
  process.env.ORCHESTRA_HOME = home;
  try {
    const db = bus.openBus(bus.busPath(), {});
    try { startRun(db, { id: LOOP, kind: 'mission', coordinator: LOOP }, DEFAULT_BUS_SWITCHES); } finally { db.close(); }
  } finally { if (prev === undefined) delete process.env.ORCHESTRA_HOME; else process.env.ORCHESTRA_HOME = prev; }
  updateState(stateFile(home, LOOP), () => applyTicketPatch(newState(LOOP, { target: 'main', repo: null, now: '2026-01-01T00:00:00Z' }), 'T2', { status: 'started', dependsOn: [], branch: 'impl-t2', implementer: IMPL }, '2026-01-01T00:00:00Z'));
  const orchestraIn = (cwd: string, ...a: string[]) => {
    const env: Record<string, string> = { ...(process.env as Record<string, string>), ORCHESTRA_HOME: home, HOME: home, ORCHESTRA_WS_ID: IMPL, ORCHESTRA_RUN_ID: LOOP, ORCHESTRA_SOCK: path.join(home, 'no-app.sock') };
    for (const k of ['ORCHESTRA_SESSION_KEY', 'ORCHESTRA_WS_ID_IDENTITY', 'ORCHESTRA_COORDINATOR_GENERATION']) delete env[k];
    const r = spawnSync(process.execPath, [CLI, ...a, '--run', LOOP], { encoding: 'utf8', env, cwd, timeout: 60_000 });
    return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
  };
  const orchestra = (...a: string[]) => orchestraIn(repo, ...a);
  return { home, repo, orchestra, orchestraIn, commit, record: () => readLoopState(home, LOOP)?.loop.nominated?.T2 };
}
const DECLARING = { checks: [], repoChecks: { run: 'sh check.sh' } };
/** The command the refusal names, run as printed. */
function runNamed(w: World, stderr: string): { code: number; stdout: string; stderr: string } {
  const named = /`orchestra (fanout check \S+ --head [0-9a-f]+) --run (\S+)`/.exec(stderr);
  assert.ok(named, `the refusal names the command to run: ${stderr}`);
  assert.equal(named[2], LOOP);
  return w.orchestra(...named[1].split(' '));
}

test('#1154 (5) built CLI: `fanout nominate` and `status fixed` are refused without a passing record for that head\'s tree, and the command they name lets them through', needsBuild, (t) => {
  const w = world(t, DECLARING);
  const nominate = w.orchestra('fanout', 'nominate', 'T2');
  assert.equal(nominate.code, 2, nominate.stderr);
  assert.match(nominate.stderr, /\[nominate-checks\].*`sh check\.sh`.*no passing record/s);
  assert.equal(w.record(), undefined, 'a refused nomination wrote nothing');
  const fixed = w.orchestra('fanout', 'status', 'T2', 'fixed', 'done');
  assert.equal(fixed.code, 2, fixed.stderr);
  assert.match(fixed.stderr, /\[status-checks\]/);
  const check = runNamed(w, nominate.stderr); // the switch preNominationChecks is off: the declaration alone lets the check run
  assert.equal(check.code, 0, check.stderr + check.stdout);
  assert.equal(w.orchestra('fanout', 'nominate', 'T2').code, 0);
  assert.ok(w.record(), 'the nomination is recorded');
  assert.equal(w.orchestra('fanout', 'status', 'T2', 'fixed', 'done').code, 0);
  // the record is the TREE's: a commit that changes content is asked again, a commit that keeps it is not
  w.commit({ 'a.txt': 'three\n' });
  const moved = w.orchestra('fanout', 'status', 'T2', 'fixed');
  assert.equal(moved.code, 2, moved.stderr);
  assert.match(moved.stderr, /\[status-checks\]/);
  w.commit({ 'a.txt': 'two\n' });
  assert.equal(w.orchestra('fanout', 'status', 'T2', 'fixed').code, 0, 'the tree that passed before');
});

test('#1154 (5) built CLI: `status fixed` judges the PUSHED head — a checked but unpushed head is refused', needsBuild, (t) => {
  const w = world(t, DECLARING);
  w.commit({ 'a.txt': 'local only\n' }, false);
  assert.equal(w.orchestra('fanout', 'check', 'T2', '--head', execFileSync('git', ['rev-parse', 'HEAD'], { cwd: w.repo, encoding: 'utf8' }).trim()).code, 0);
  const fixed = w.orchestra('fanout', 'status', 'T2', 'fixed');
  assert.equal(fixed.code, 2, fixed.stderr);
  assert.match(fixed.stderr, /\[status-not-pushed\]/);
});

function redHead(t: After): { w: World; head: string } {
  const w = world(t, DECLARING);
  const head = w.commit({ RED: '' });
  const check = w.orchestra('fanout', 'check', 'T2', '--head', head);
  assert.equal(check.code, 2, check.stderr + check.stdout);
  assert.match(check.stdout, /RED src\/x\.ts/);
  return { w, head };
}

test('#1154 (8) must-FAIL built CLI: a nomination on a head whose checks are red is refused, with the red file', needsBuild, (t) => {
  const { w } = redHead(t);
  const r = w.orchestra('fanout', 'nominate', 'T2');
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /\[nominate-checks\].*its checks are RED.*RED src\/x\.ts: the pin is broken.*orchestra fanout check T2 --head/s);
  assert.equal(w.record(), undefined);
});

test('#1154 (8) must-FAIL built CLI: a « fixed » on a head whose checks are red is refused and the loop is not told', needsBuild, (t) => {
  const { w } = redHead(t);
  const r = w.orchestra('fanout', 'status', 'T2', 'fixed', 'all good');
  assert.equal(r.code, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /\[status-checks\].*its checks are RED.*RED src\/x\.ts/s);
  assert.doesNotMatch(r.stdout, /sent to the loop/);
  for (const code of ['pushed', 'synced', 'connected']) assert.match(w.orchestra('fanout', 'status', 'T2', code).stderr, /\[status-checks\]/, `${code} announces a head too`);
  for (const code of ['progress', 'blocked']) assert.equal(w.orchestra('fanout', 'status', 'T2', code, 'the checks are red').code, 0, `${code} is never refused`);
});

test('#1154 (5) must-FAIL built CLI: a « fixed » typed outside the worktree judges the worktree\'s head, not the directory it is typed in', needsBuild, (t) => {
  const { w } = redHead(t);
  const elsewhere = mkdtempSync(path.join(os.tmpdir(), 'repo-checks-elsewhere-'));
  t.after(() => rmSync(elsewhere, { recursive: true, force: true }));
  for (const [label, prepare] of [['no repository', () => {}], ['another repository', () => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', 'init', '-q'], { cwd: elsewhere })]] as const) {
    prepare();
    const r = w.orchestraIn(elsewhere, 'fanout', 'status', 'T2', 'fixed');
    assert.equal(r.code, 2, `${label}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /\[status-checks\].*RED src\/x\.ts/s, label);
  }
});

for (const [label, checksFile] of [['no checks file', null], ['a checks file with no repoChecks', { checks: [{ run: 'sh check.sh' }] }]] as const) {
  test(`#1154 (6) built CLI: a repo that declares no repo-wide command behaves as before (${label}): red or not, nominate and fixed pass, nothing is recorded`, needsBuild, (t) => {
    const w = world(t, checksFile);
    const head = w.commit({ RED: '' });
    const check = w.orchestra('fanout', 'check', 'T2', '--head', head);
    assert.equal(check.code, 1, 'switch off and nothing declared: fanout check refuses as before');
    assert.match(check.stderr, /preNominationChecks is off/);
    const nominate = w.orchestra('fanout', 'nominate', 'T2');
    assert.equal(nominate.code, 0, nominate.stderr);
    assert.equal(w.orchestra('fanout', 'status', 'T2', 'fixed').code, 0);
    assert.equal(w.orchestraIn(os.tmpdir(), 'fanout', 'status', 'T2', 'fixed').code, 0, 'from outside the worktree too');
    assert.equal(readState(stateFile(w.home, LOOP))!.tickets.T2.checks, undefined);
  });
}

test('#1154: the declaration — a broken file that names repoChecks is refused, any other broken file is not this rule\'s', () => {
  assert.equal(declaredRepoChecks(null), null);
  assert.equal(declaredRepoChecks('{'), null);
  assert.deepEqual(declaredRepoChecks('{"repoChecks":{"run":"x"}}'), { run: 'x', cwd: '.', timeoutSec: 300 });
  for (const bad of ['{"repoChecks":', '{"repoChecks":{}}', '{"repoChecks":"pnpm x"}', '{"repoChecks":{"run":"x","cwd":"../up"}}']) assert.throws(() => declaredRepoChecks(bad), ChecksFileError, bad);
});
