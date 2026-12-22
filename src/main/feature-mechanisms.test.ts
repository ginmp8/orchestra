import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FEATURE_CATALOGUE } from '../shared/feature-catalogue.ts';
import { MECHANISMS, newWatch, observe, expire, MECHANISM_WINDOW_MS } from '../shared/feature-effects.ts';
import { armMechanism, installFiringRecorder, noteErrorRow, noteTurnEnd } from './feature-watch.ts';

// #1048 — each mécanisme through its REAL path, one SUBPROCESS per arm (scripts/e2e-feature-mechanisms.mjs; needs the resolution hook).

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RIG = path.join(REPO, 'scripts', 'e2e-feature-mechanisms.mjs');
const REGISTER = path.join(REPO, 'scripts', '.r2-register.mjs');
const BASE = path.join(os.homedir(), '.cache', `e2e-feature-mechanisms-unit-${process.pid}`);

interface Figures { firings: number; effect: number; noEffect: number; pending: number; unknown: number }
interface Arm { arm: string; rows: Record<string, Figures>; sources: { feature: string; source: string }[]; [k: string]: unknown }

function runArm(arm: string, opts: { home?: string; env?: Record<string, string> } = {}): Arm {
  const out = execFileSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', REGISTER, RIG, arm], {
    encoding: 'utf8', timeout: 120_000, cwd: REPO, stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, E2E_HOME: path.join(BASE, opts.home ?? arm), ...opts.env },
  });
  const line = out.split('\n').filter((l) => l.startsWith('{"arm"')).pop();
  assert.ok(line, `arm ${arm} produced no result line — the rig did not run`);
  const r = JSON.parse(line) as Arm & { error?: string };
  assert.equal(r.arm, arm);
  assert.equal(r.error, undefined);
  return r;
}
const fig = (effect: number, noEffect: number, pending: number, unknown: number): Figures => ({ firings: effect + noEffect + pending + unknown, effect, noEffect, pending, unknown });

test.after(() => fs.rmSync(BASE, { recursive: true, force: true }));

const FIRED: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['veille_ok', ['veille']],
  ['reveil_effect', ['reveil']],
  ['relance', ['relance']],
  ['vague', ['vague-endormie']],
  ['reprise_goes_on', ['auto-reprise']],
  ['quota_goes_on', ['quota-resume']],
  ['avis', ['end-notice']],
  ['admission', ['admission']],
  ['plafond_and_oom', ['memory-cap', 'docker-limits']],
  ['docker_refusal', ['docker-limits']],
  ['restarts', ['auto-restarts']],
];

test('1. each of the 11 mécanismes, fired through its real path, adds one firing with source host', () => {
  const seen = new Set<string>();
  for (const [arm, features] of FIRED) {
    const r = runArm(arm);
    assert.deepEqual(Object.keys(r.rows).sort(), [...features].sort(), arm);
    for (const f of features) assert.equal(r.rows[f].firings, 1, `${arm}: ${f}`);
    assert.deepEqual(r.sources, features.map((feature) => ({ feature, source: 'host' })), arm);
    features.forEach((f) => seen.add(f));
  }
  assert.equal(seen.size, 11);
});

test('2. a Réveil followed by a turn with an action within 10 minutes has its effect; one followed by nothing does not', () => {
  assert.deepEqual(runArm('reveil_effect').rows.reveil, fig(1, 0, 0, 0));
  const nothing = runArm('reveil_nothing');
  assert.deepEqual(nothing.beforeExpiry, fig(0, 0, 1, 0), 'window open = pending, neither');
  assert.deepEqual(nothing.rows.reveil, fig(0, 1, 0, 0));
  assert.deepEqual(runArm('reveil_turn_only').rows.reveil, fig(0, 1, 0, 0), 'a turn with no action is no effect');
});

test('3. a Veille whose agent comes back with an error does not have its effect', () => {
  const failed = runArm('veille_error');
  assert.deepEqual(failed.hibernated, ['v1']);
  assert.deepEqual(failed.atVeille, fig(0, 0, 1, 0));
  assert.deepEqual(failed.rows.veille, fig(0, 1, 0, 0));
  assert.deepEqual(runArm('veille_ok').rows.veille, fig(1, 0, 0, 0), 'control: a clean come-back has it');
});

test('4. a resume that hits the same limit at once does not have its effect', () => {
  assert.deepEqual(runArm('quota_same_limit').rows['quota-resume'], fig(0, 1, 0, 0));
  assert.deepEqual(runArm('reprise_same_limit').rows['auto-reprise'], fig(0, 1, 0, 0));
  assert.deepEqual(runArm('quota_goes_on').rows['quota-resume'], fig(1, 0, 0, 0), 'control');
  const queued = runArm('quota_queued');
  assert.deepEqual([queued.sent, queued.left], [1, 0]);
  assert.deepEqual(queued.rows['quota-resume'], fig(1, 0, 0, 0), 'a resume through the queued prompt counts once');
  assert.deepEqual(runArm('reprise_goes_on').rows['auto-reprise'], fig(1, 0, 0, 0), 'control');
});

test('a queued resume the human sends himself is never counted, not even on a later queued prompt', () => {
  const r = runArm('quota_manual_send');
  assert.deepEqual([r.handed, r.sent], [null, 2], 'handed over to the queue, then both sends happened');
  assert.equal(r.rows['quota-resume'], undefined);
});

test('the automatic Reprise of a memory Pause is a Reprise automatique; paused again at once = no effect', () => {
  const goes = runArm('memory_goes_on');
  assert.deepEqual(goes.atReprise, fig(0, 0, 1, 0));
  assert.deepEqual(goes.rows['auto-reprise'], fig(1, 0, 0, 0));
  assert.deepEqual(runArm('memory_paused_again').rows['auto-reprise'], fig(0, 1, 0, 0));
});

test('5. an Avis de fin de boucle has its effect only once the parent has read it', () => {
  const r = runArm('avis');
  assert.equal(r.ended, true);
  assert.deepEqual(r.unread, fig(0, 0, 1, 0));
  assert.deepEqual(r.taken, fig(0, 0, 1, 0), 'a lot taken and not acked is not read');
  assert.deepEqual(r.rows['end-notice'], fig(1, 0, 0, 0));
});

test('6. a host restart inside the window gives unknown, never a failure', () => {
  assert.deepEqual(runArm('reveil_left_pending', { home: 'restart' }).rows.reveil, fig(0, 0, 1, 0));
  assert.deepEqual(runArm('after_restart', { home: 'restart', env: { E2E_KEEP: '1' } }).rows.reveil, fig(0, 0, 0, 1));
});

test('7. the report shows firings, effects, and pending / unknown apart', () => {
  runArm('reveil_left_pending', { home: 'report' });
  const r = runArm('report', { home: 'report', env: { E2E_KEEP: '1' } });
  assert.match(r.text as string, /Réveil \[reveil\] — counted since \d{4}-\d\d-\d\d\n {3}7d: 4 firing\(s\) — effect 1, no effect 1, pending 1, unknown 1\n/);
  assert.match(r.text as string, /Docker limits \[docker-limits\] — counted since \d{4}-\d\d-\d\d\n {3}7d: 0 firing\(s\)\n/, 'a filet de sécurité shows firings only');
  assert.deepEqual((r.json as { figures: Record<string, Figures> }).figures['7'], fig(1, 1, 1, 1));
});

test('every mécanisme is counted since the day the host first counts it, fired or not', () => {
  const r = runArm('counted');
  const since = r.since as [string, string | null][];
  assert.equal(since.length, 11);
  assert.deepEqual(since.filter(([, day]) => day !== r.today), []);
  const off = runArm('counted', { home: 'counted-off', env: { E2E_NO_COUNTING: '1' } });
  assert.equal((off.since as [string, string | null][]).filter(([, day]) => day !== null).length, 0, 'control: no host, not counted yet');
});

test('a store that cannot be written never stops the mécanisme, and the report shows the gap', () => {
  const r = runArm('unwritable');
  assert.equal(r.delivered, 1);
  assert.equal(r.gaps, 1);
});

test('control: without the host\'s counting started, the same real paths record nothing', () => {
  for (const arm of ['reveil_nothing', 'plafond_and_oom', 'restarts']) assert.deepEqual(runArm(arm, { home: `off-${arm}`, env: { E2E_NO_COUNTING: '1' } }).rows, {}, arm);
});

test('every mécanisme id is a catalogue mécanisme, and « never judged » = safety net', () => {
  for (const { feature, rule } of Object.values(MECHANISMS)) {
    const entry = FEATURE_CATALOGUE.find((f) => f.id === feature);
    assert.ok(entry?.mechanism, `${feature} is not a mécanisme of the catalogue`);
    assert.equal(entry.safetyNet, rule === 'none', feature);
  }
});

test('rules: an interrupted turn decides nothing; another account\'s limit is not « the same limit »', () => {
  const veille = newWatch('comeback', 0, { subjects: ['a'] });
  assert.equal(observe(veille, { t: 'turn-end', ws: 'a', result: 'interrupted' }), null);
  assert.equal(expire(veille, 100 * MECHANISM_WINDOW_MS), null, 'a Veille waits for the come-back');
  const resume = newWatch('goes-on', 0, { subjects: ['a'], accounts: ['x'] });
  assert.equal(observe(resume, { t: 'limit', ws: 'b', account: 'y' }), null);
  assert.equal(observe(resume, { t: 'limit', ws: 'b', account: 'x' }), 'no-effect');
  assert.equal(expire(newWatch('goes-on', 0, { subjects: ['a'] }), MECHANISM_WINDOW_MS), 'no-effect', 'no turn = it did not go on');
});

test('an error row ends a turn that has no turn-end (a start that failed), and never overrides the turn-end it comes with', async () => {
  const settled: string[] = [];
  installFiringRecorder(() => ({ settle: (o) => settled.push(o) }));
  armMechanism('veille', { subjects: ['a'] }).fired();
  noteErrorRow('a');
  noteTurnEnd('a', 'interrupted'); // a human's Stop: error row, then its interrupted end
  await null;
  assert.deepEqual(settled, []);
  noteErrorRow('a');
  await null;
  assert.deepEqual(settled, ['no-effect']);
  installFiringRecorder(null);
});

test('wiring: the host starts the counting, and the keeper hands its relay the firing file', () => {
  const read = (f: string) => fs.readFileSync(path.join(REPO, f), 'utf8');
  assert.match(read('src/main/host-services.ts'), /\n\s*startFeatureMechanisms\(\);/);
  assert.match(read('src/keeper/index.ts'), /appendKeeperFiring\(path\.join\(path\.dirname\(pidPath\), 'feature-firings\.jsonl'\)/);
  assert.match(read('src/keeper/index.ts'), /createDockerRelay\(\{[\s\S]{0,600}?onFiring/);
});
