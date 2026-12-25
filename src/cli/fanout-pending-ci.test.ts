// #1153 — the review order leaves without waiting for CI; a defect is recorded at once with the unproven criteria « pending »; only an approval waits for CI.
// One test per acceptance criterion of the ticket, each through the real loop (dummy fleet) or the real `fanout record` verb. Mutants: scripts/fanout-ci-read-mutants.mjs.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runRecord, RECORD_USAGE } from './fanout-record.ts';
import type { FanoutDeps, Runner } from './fanout-state.ts';
import { parseScenario, runDummyLoop, type Scenario } from '../shared/fanout-loop-dummy.ts';
import { eventsFile, readEvents, type LoopEvent } from '../shared/fanout-loop-events.ts';
import { renderSummary, summarize } from '../shared/fanout-audit.ts';
import { applyTicketPatch, newState, readState, setPlan, stateFile, writeStateAtomic, type FanoutState } from '../shared/fanout-state.ts';
import { renderLoopReviewerRole } from '../shared/fanout-loop-roles.ts';
import { renderBriefOf } from '../shared/fanout-review.ts';
import { provenLinesOf } from '../shared/fanout-loop-ci-read.ts';
import { readLoopSide } from '../shared/fanout-loop-side.ts';
import type { IdentityResolution } from '../shared/session-identity.ts';

const NOW = '2026-12-25T10:00:00.000Z';
const A = 'a'.repeat(40);
const dir = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'shared', 'fanout-loop-scenarios');
const made: string[] = [];
const tmp = (): string => { const d = fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'fanout-1153-')); made.push(d); return d; };
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const OPTS = { stallMs: 4 * 3_600_000, maxPasses: 3000, criteriaTests: true, ciWaitMs: 60 * 60_000 };
const CI_MS = 25 * 60_000; // far longer than a review (5 min): a held order would show
const journal = (home: string, run: string): LoopEvent[] => readEvents(eventsFile(home, run)).events;
function slowScenario(run: string): Scenario {
  const sc = parseScenario(JSON.parse(fs.readFileSync(path.join(dir, 'criteria-tests-ci-preread.json'), 'utf8')));
  sc.run = run;
  sc.timing = { ciMs: CI_MS };
  return sc;
}
/** The whole run, with the REAL reviewer brief rendered at every review order, from the state and the sidecar of that moment (as `fanout review` does). */
async function slowRun(run: string) {
  const home = tmp();
  const briefs: Array<{ ticket: string; head: string; text: string }> = [];
  const r = await runDummyLoop({
    home, scenario: slowScenario(run), options: OPTS,
    wrap: (d) => {
      const spawn = d.fleet.spawnReviewer.bind(d.fleet);
      d.fleet.spawnReviewer = async (ticket: string, head: string) => {
        const st = readState(stateFile(home, run))!;
        briefs.push({ ticket, head, text: renderBriefOf(st, ticket, { kind: 'spawn', head, base: null, loop: true, ciProven: provenLinesOf(readLoopSide(home, run), ticket, head) }).text });
        return spawn(ticket, head);
      };
      return d;
    },
  });
  return { home, r, briefs, ev: journal(home, run) };
}
/** (ci-start of `head`).doneAt in the dummy world — when the CI of that head ends */
const ciEnd = (events: Array<Record<string, unknown>>, head: string): number => events.find((e) => e.ev === 'ci-start' && e.head === head)!.doneAt as number;

// ── criterion 1 ───────────────────────────────────────────────────────────────────────────────────────────────────
test('criterion 1: a new head\'s review order leaves without waiting for its CI, the first head and the fix head', async () => {
  const { r } = await slowRun('p1153-order');
  assert.equal(r.result.exit, 0, `${r.result.reason ?? ''} ${JSON.stringify(r.result.report.parked)}`);
  const orders = r.world.events.filter((e) => e.ev === 'review-spawn' || e.ev === 'review-wake');
  assert.equal(orders.length, 4, 'T1, T2, T3 first head, T3 fix head');
  for (const o of orders) assert.ok((o.t as number) < ciEnd(r.world.events, o.head as string), `${String(o.ticket)}: ordered at ${String(o.t)}, before the CI of ${String(o.head).slice(0, 8)} ended`);
});

// ── criteria 2 and 3: the verb ────────────────────────────────────────────────────────────────────────────────────
const SPEC = 'List the carriers.\n\n## Acceptance criteria\n- [ ] The list shows every carrier.\n- [ ] A removed carrier is not listed.\n';
const FILE = 'src/carriers.test.ts';
const onHead: Runner = (cmd, args) => (cmd === 'git' && args[0] === 'show' && args[1] === `${A}:${FILE}` ? { code: 0, stdout: 'it(\'lists every carrier\')\nit(\'skips a removed one\')\n', stderr: '' } : { code: 1, stdout: '', stderr: 'offline' });
const HOST: IdentityResolution = { source: 'host', runId: 'r1', generation: null };
const depsOf = (home: string, stdin: string): FanoutDeps => ({ env: { ORCHESTRA_HOME: home, ORCHESTRA_WS_ID: 'rev1' }, cwd: home, runner: onHead, now: () => NOW, readStdin: () => stdin, identity: HOST });
function seed(home: string): void {
  let s: FanoutState = newState('r1', { now: NOW, switches: { seatRecords: 'on', criteriaTests: 'on' } as never });
  s = setPlan(s, ['T1'], 'declare', NOW);
  s = applyTicketPatch(s, 'T1', { dependsOn: [], status: 'nominated', branch: 't1', head: A, implementer: 'impl1' }, NOW);
  s = { ...s, tickets: { ...s.tickets, T1: { ...s.tickets.T1, spec: 'https://example.test/issues/1', specText: SPEC, review: { reviewer: { id: 'rev1', name: 'review-T1', at: NOW }, head: A, base: null, briefs: [{ n: 1, kind: 'spawn', head: A, base: null, hash: '1'.repeat(64), text: 'brief', reviewer: 'rev1', at: NOW }] } } } };
  writeStateAtomic(stateFile(home, 'r1'), s);
}
const record = (home: string, verdict: string, json: unknown) => runRecord(['T1', '--run', 'r1', '--head', A, '--verdict', verdict, '--json', '-'], depsOf(home, JSON.stringify(json)));
const PENDING = { 1: { test: `${FILE}::lists every carrier`, source: 'pending' }, 2: { test: `${FILE}::skips a removed one`, source: 'pending' } };
const DEFECT = { F1: { severity: 'MAJOR', evidence: 'argued', action: 'fix', text: 'src/carriers.ts:3 a removed carrier is still listed' } };
const answers = { criteria: { 1: 'met', 2: 'met' } };

test('criterion 2: `fanout record --verdict changes-requested` accepts criteria pending on CI when it carries a finding to fix', () => {
  const home = tmp(); seed(home);
  const r = record(home, 'changes-requested', { ...answers, findings: DEFECT, tests: PENDING });
  assert.equal(r.code, 0, r.stderr);
  const rv = readState(stateFile(home, 'r1'))!.tickets.T1.reviews!.at(-1)!;
  assert.equal(rv.verdict, 'changes-requested');
  assert.deepEqual(rv.tests, PENDING);
  assert.deepEqual(rv.findings, ['F1'], 'no finding is made for a pending criterion');
  // with nothing to fix (a `later` finding is not one) the pending marks are refused
  const none = tmp(); seed(none);
  const later = record(none, 'changes-requested', { ...answers, findings: { F1: { ...DEFECT.F1, action: 'later' } }, tests: PENDING });
  assert.equal(later.code, 2);
  assert.match(later.stderr, /^\[criteria-tests-pending-no-fix\] criterion 1, 2 /);
  assert.equal(readState(stateFile(none, 'r1'))!.tickets.T1.reviews, undefined, 'nothing recorded');
  assert.match(RECORD_USAGE, /"source":"pending"/);
});

test('criterion 3: `--verdict approve` with a criterion pending is refused, naming the criterion', () => {
  const home = tmp(); seed(home);
  const green = { test: `${FILE}::lists every carrier`, result: 'green', source: 'ran', why: 'outside-ci' };
  const r = record(home, 'approve', { ...answers, tests: { 1: green, 2: PENDING[2] } });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /^\[criteria-tests-pending\] approve with criterion 2 still pending on CI \(2: A removed carrier is not listed\.\)/);
  assert.equal(readState(stateFile(home, 'r1'))!.tickets.T1.reviews, undefined, 'nothing recorded');
});

// ── criterion 4 ───────────────────────────────────────────────────────────────────────────────────────────────────
test('criterion 4: the role text says record as soon as you have a defect to fix and have finished reading; wait for CI only to approve', async () => {
  const sentence = /Record as soon as you have a defect to fix and have finished reading; wait for CI only to approve/;
  assert.match(renderLoopReviewerRole({ criteriaTests: 'on' }), sentence, 'the role file the loop installs');
  const { briefs } = await slowRun('p1153-role');
  assert.match(briefs[0].text, sentence, 'and the brief of a review order');
});

// ── criterion 5 ───────────────────────────────────────────────────────────────────────────────────────────────────
test('criterion 5: a reviewer waiting for CI to approve runs nothing CI is about to prove, and gets the loop\'s CI reading once CI ends', async () => {
  const { r, briefs, ev } = await slowRun('p1153-wait');
  assert.equal(r.result.exit, 0, `${r.result.reason ?? ''}`);
  const brief = briefs.find((b) => b.ticket === 'T1')!.text;
  assert.match(brief, /The CI of THIS head is still running\. Do NOT run these tests locally — CI is about to prove them\./);
  assert.match(brief, /end your turn — the loop sends you its CI reading when the CI ends/);
  assert.doesNotMatch(brief, /Run locally ONLY/);
  const t1 = r.world.events.filter((e) => e.ticket === 'T1');
  const reading = t1.find((e) => e.ev === 'ci-reading-read')!;
  assert.ok((reading.t as number) >= ciEnd(r.world.events, t1.find((e) => e.ev === 'review-spawn')!.head as string), 'the reading follows the end of the CI');
  assert.match(reading.text as string, /^CI READING T1 [0-9a-f]{12}\nThe CI of [0-9a-f]{12} has ended/);
  assert.match(reading.text as string, /Already proven by the LOOP[\s\S]*"source":"ci"[\s\S]*Every test is proven by CI: no local run/);
  assert.match(reading.text as string, /Record your verdict on this head now: orchestra fanout record T1 /);
  const map = ev.find((e) => e.kind === 'criteria-map' && e.ticket === 'T1')!;
  assert.deepEqual([map.verdict, map.ci, map.ran], ['approve', 2, 0], 'approved on CI proofs, no local run');
  assert.equal(r.world.events.filter((e) => e.ev === 'review-reminder').length, 0, 'the waiting reviewer is not nagged as idle');
  assert.equal(ev.filter((e) => e.kind === 'ladder').length, 0);
});

// ── criterion 6 ───────────────────────────────────────────────────────────────────────────────────────────────────
test('criterion 6: a pending criterion counts neither as green nor as a missing test in the audit', async () => {
  const { r, ev } = await slowRun('p1153-audit');
  assert.equal(r.result.exit, 0, `${r.result.reason ?? ''}`);
  const first = ev.find((e) => e.kind === 'criteria-map' && e.ticket === 'T3')!;
  assert.deepEqual([first.verdict, first.pending, first.withTest, first.none, first.ran, first.ci], ['changes-requested', 1, 1, 0, 0, 0]);
  const run = ev.find((e) => e.kind === 'criteria-run' && e.ticket === 'T3')!;
  assert.deepEqual([run.green, run.red, run.runs], [0, 0, []], 'no run result for a pending criterion');
  const s = summarize({ events: ev.filter((e) => e.ticket === 'T3' && e.review === 1), tickets: [], bad: 0, run: 'x' } as never);
  assert.deepEqual(s.criteriaTests, { reviews: 1, criteria: 1, withTest: 1, green: 0, red: 0, approvalsMissingTest: 0, pending: 1 });
  assert.match(renderSummary(s, 'S').join('\n'), /criteria tests 1\/1 criteria with a test over 1 review\(s\); runs green 0, red 0, pending on CI 1; approvals with a missing test 0/);
});

// ── criterion 7: the two must-fails ───────────────────────────────────────────────────────────────────────────────
test('criterion 7a (must fail): an approval recorded with a pending criterion', () => {
  const home = tmp(); seed(home);
  const r = record(home, 'approve', { ...answers, tests: PENDING });
  assert.equal(r.code, 2, 'refused');
  assert.match(r.stderr, /^\[criteria-tests-pending\] approve with criterion 1, 2 still pending on CI/);
  assert.equal(readState(stateFile(home, 'r1'))!.tickets.T1.reviews, undefined);
});

test('criterion 7b (must fail): a review order held for CI, even a CI longer than the whole wait bound holds no order', async () => {
  const home = tmp();
  const sc = slowScenario('p1153-held');
  sc.timing = { ciMs: 90 * 60_000 };
  const r = await runDummyLoop({ home, scenario: sc, options: { ...OPTS, ciWaitMs: 40 * 60_000, stallMs: 8 * 3_600_000 } });
  const orders = r.world.events.filter((e) => e.ev === 'review-spawn');
  assert.equal(orders.length, 3);
  const firstNomination = r.world.events.find((e) => e.ev === 'ci-start')!.t as number;
  for (const o of orders) assert.ok((o.t as number) - firstNomination < 10 * 60_000, `${String(o.ticket)}: ordered ${Math.round(((o.t as number) - firstNomination) / 60_000)} min after its CI started, not at its end or at the bound`);
});

// ── criterion 5, the harder paths ─────────────────────────────────────────────────────────────────────────────────
/** T1 alone, its reviewer's script chosen; `wrap` as the product wires fleet + forge */
function oneTicket(run: string, implementer: unknown[], reviewer: unknown[]): Scenario {
  const sc = slowScenario(run);
  sc.repo.tickets = [sc.repo.tickets[0]];
  sc.agents = { T1: { implementer, reviewer } } as Scenario['agents'];
  return sc;
}
const PEND = { do: 'changes', tests: { 1: 'pending', 2: 'pending' } };
const BUILD = [{ do: 'code' }, { do: 'nominate' }];

test('criterion 5: a re-read of the same head after a pending verdict still gets the CI reading', async () => {
  const home = tmp();
  const r = await runDummyLoop({ home, scenario: oneTicket('p1153-reread', [...BUILD, { do: 'fixnc', onOrder: true }], [PEND, { do: 'approve' }]), options: OPTS });
  assert.equal(r.result.exit, 0, `${r.result.reason ?? ''} ${JSON.stringify(r.result.report.parked)}`);
  assert.equal(r.world.events.filter((e) => e.ev === 'ci-reading-read').length, 1);
  const last = journal(home, 'p1153-reread').filter((e) => e.kind === 'criteria-map').at(-1)!;
  assert.deepEqual([last.verdict, last.ci, last.ran], ['approve', 2, 0]);
});

test('criterion 5: a CI log that throws on every later read does not lift the wait bound, the reviewer is told', async () => {
  const home = tmp();
  const told: string[] = [];
  const r = await runDummyLoop({
    home, scenario: oneTicket('p1153-throws', BUILD, [{ do: 'approve' }]), options: { ...OPTS, ciWaitMs: 5 * 60_000 },
    wrap: (d) => {
      const read = d.forge.ciTestLog!.bind(d.forge);
      let calls = 0;
      d.forge.ciTestLog = async (n: number, head: string, files: string[]) => {
        if (++calls > 1 && !told.length) throw new Error('artifact download failed');
        return read(n, head, files);
      };
      const wake = d.fleet.wake.bind(d.fleet);
      d.fleet.wake = async (ws: string, text: string) => { if (text.startsWith('CI READING ')) told.push(text); return wake(ws, text); };
      return d;
    },
  });
  assert.match(told[0] ?? '', /still not readable after \d+ min: the loop stops waiting/);
  assert.ok(journal(home, 'p1153-throws').some((e) => e.kind === 'criteria-ci' && e.reason === 'wait-expired'));
  assert.equal(r.result.exit, 0, `${r.result.reason ?? ''} ${JSON.stringify(r.result.report.parked)}`);
});

test('criterion 5: a reminder after the reading carries the reading, not only the brief that said to wait', async () => {
  const home = tmp();
  const reminders: string[] = [];
  await runDummyLoop({
    home, scenario: oneTicket('p1153-reminder', BUILD, [{ do: 'silent' }, { do: 'silent' }, { do: 'approve' }]), options: OPTS,
    wrap: (d) => {
      const wake = d.fleet.wake.bind(d.fleet);
      d.fleet.wake = async (ws: string, text: string) => { if (text.includes('REMINDER — ')) reminders.push(text); return wake(ws, text); };
      return d;
    },
  });
  assert.match(reminders[0] ?? '', /its « still running » wait is over\.\nAlready proven by the LOOP/);
});

test('criterion 5: a re-read of an approve recorded while the CI ran is not awaited for ever, the silent reviewer is woken', async () => {
  const home = tmp();
  const told: string[] = [];
  const r = await runDummyLoop({
    home, scenario: oneTicket('p1153-approve-reread', BUILD, [{ do: 'approve', tests: { 1: 'path-filter', 2: 'path-filter' } }, { do: 'silent' }, { do: 'silent' }, { do: 'approve' }]), options: OPTS,
    wrap: (d) => {
      const wake = d.fleet.wake.bind(d.fleet);
      d.fleet.wake = async (ws: string, text: string) => { told.push(text.split('\n')[0]); return wake(ws, text); };
      return d;
    },
  });
  assert.equal(r.result.exit, 0, `${r.result.reason ?? ''} ${JSON.stringify(r.result.report.parked)}`);
  assert.ok(told.some((t) => t.startsWith('CI READING T1 ')), 'the reading reaches the re-read');
  assert.ok(told.some((t) => t.startsWith('RE-ORDER — ') && t.includes('(re-read)')), `the silent reviewer is woken: ${JSON.stringify(told)}`);
});
