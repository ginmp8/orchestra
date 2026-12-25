// #1152 — a changes-requested review that lands on a head the author already replaced: its open findings still reach the author. One test per acceptance criterion, each on the whole loop over the dummy fleet.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildDummy, parseScenario, runDummyLoop, type Dummy, type DummyWorld, type Scenario, type Step } from './fanout-loop-dummy.ts';
import { DEFAULT_OPTIONS, LoopKilled, runLoop } from './fanout-loop.ts';
import { eventsFile, readEvents } from './fanout-loop-events.ts';
import { readLoopState } from './fanout-loop-side.ts';
import { runAudit } from '../cli/fanout-audit.ts';
import type { FanoutDeps } from '../cli/fanout-state.ts';

const made: string[] = [];
const tmp = (): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fanout-replaced-')); made.push(d); return d; };
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

const RUN = 'replaced-head';
const OPTS = { stallMs: 30 * 60_000, maxPasses: 1500 };
const scenario = (implementer: Step[], reviewer: Step[]): Scenario =>
  parseScenario({ version: 1, run: RUN, repo: { tickets: [{ id: 'T1', dependsOn: [], spec: 'spec/T1.md' }] }, agents: { T1: { implementer, reviewer } } });
const AUTHOR: Step[] = [{ do: 'code' }, { do: 'nominate' }];
const FIX: Step = { do: 'fix', onOrder: true, afterMs: 900_000 };
const LATE = (findings: string[], more: Partial<Step> = {}): Step => ({ do: 'changes', findings, authorPushesFirst: true, ...more });
/** the plain case: the reviewer's changes land on a head the author already replaced */
const plain = (): Scenario => scenario([...AUTHOR, FIX], [LATE(['F1']), { do: 'approve' }]);

const batches = (w: DummyWorld): string[] => w.events.filter((e) => e.ev === 'corrections-batch').map((e) => String(e.text));
const ids = (text: string): string[] => [...text.matchAll(/^\d+\. (\S+) /gm)].map((m) => m[1]);
const early = (w: DummyWorld): Array<{ head: string; read: string }> => w.events.filter((e) => e.ev === 'early-push').map((e) => ({ head: String(e.head), read: String(e.read) }));
const reviewOrders = (w: DummyWorld, head: string): number => w.events.filter((e) => (e.ev === 'review-spawn' || e.ev === 'review-wake') && e.head === head).length;
const journal = (home: string) => readEvents(eventsFile(home, RUN)).events;
const unsent = (home: string) => journal(home).filter((e) => e.kind === 'skip' && e.reason === 'round-not-sent');
const auditDeps = (home: string): FanoutDeps => ({ env: { ORCHESTRA_HOME: home }, cwd: home, runner: (() => ({ code: 1, stdout: '', stderr: '' })) as never, now: () => new Date(0).toISOString(), readStdin: () => '' });
const merged = (r: { result: { exit: number; report: { merged: string[] } } }): void => { assert.equal(r.result.exit, 0); assert.deepEqual(r.result.report.merged, ['T1']); };
/** the corrections wake fails while `failing()` says so (a member the host cannot reach) */
const unreachable = (failing: () => boolean) => (d: Dummy): Dummy => ({ ...d, fleet: { ...d.fleet, async wake(ws: string, text: string) { if (/^Corrections for /.test(text) && failing()) throw new Error('member unreachable'); return d.fleet.wake(ws, text); } } });

test('1: a changes-requested review on a replaced head sends its still-open findings to the author once, naming the head they were raised on', async () => {
  const home = tmp();
  const r = await runDummyLoop({ home, scenario: plain(), options: OPTS });
  const [{ head, read }] = early(r.world);
  assert.equal(batches(r.world).length, 1);
  const [text] = batches(r.world);
  assert.deepEqual(ids(text), ['F1']);
  assert.match(text, new RegExp(`raised on ${read.slice(0, 12)}, an EARLIER head of your branch \\(it is now at ${head.slice(0, 12)}\\)`));
  assert.match(text, /fix those that still hold/);
  merged(r);
  assert.deepEqual(r.violations, []);
});

test('2: findings already settled, or already sent to that author, are not sent again', async () => {
  // F1 goes out on the current head; the second review (F1 still open, F2 and F3 raised, F3 settled by the coordinator's decision) lands on a replaced head
  const home = tmp();
  const r = await runDummyLoop({ home, scenario: scenario([...AUTHOR, FIX, FIX], [{ do: 'changes', findings: ['F1'] }, LATE(['F2', 'F3'], { decides: ['F3'] }), { do: 'approve' }]), options: OPTS });
  assert.deepEqual(batches(r.world).map(ids), [['F1'], ['F2']]);
  merged(r);
  // nothing left to tell: no second message, and the round says why
  const home2 = tmp();
  const r2 = await runDummyLoop({ home: home2, scenario: scenario([...AUTHOR, FIX], [{ do: 'changes', findings: ['F1'] }, LATE([]), { do: 'approve' }]), options: OPTS });
  assert.deepEqual(batches(r2.world).map(ids), [['F1']]);
  assert.deepEqual(unsent(home2).map((e) => [e.why, e.review]), [['already-sent', 2]]);
  merged(r2);
});

test('3: an older review overtaken by a newer review is still not sent; only the latest review is', async () => {
  const home = tmp();
  const reviews = (): number => readLoopState(home, RUN)?.tickets.T1?.reviews?.length ?? 0;
  const r = await runDummyLoop({ home, scenario: scenario([...AUTHOR, FIX], [LATE(['F1']), LATE(['F2'], { closes: true }), { do: 'approve' }]), options: OPTS, wrap: unreachable(() => reviews() < 2) });
  assert.deepEqual(batches(r.world).map(ids), [['F2']]);
  assert.match(batches(r.world)[0], new RegExp(`raised on ${early(r.world)[1].read.slice(0, 12)}, an EARLIER head`));
  assert.deepEqual(unsent(home).map((e) => [e.why, e.review]), [['overtaken-by-newer-review', 1]]);
  assert.deepEqual(readLoopState(home, RUN)!.tickets.T1.rounds!.map((q) => q.n), [1, 2]);
  merged(r);
});

test('4: the newer head keeps its own review — its order is neither lost nor doubled, with the send delivered or first refused', async () => {
  for (const refusals of [0, 1]) {
    let left = refusals;
    const r = await runDummyLoop({ home: tmp(), scenario: scenario(AUTHOR, [LATE(['F1']), { do: 'approve' }]), options: OPTS, wrap: unreachable(() => left-- > 0) });
    const [{ head }] = early(r.world);
    assert.equal(batches(r.world).length, 1, `${refusals} refusal(s)`);
    assert.equal(reviewOrders(r.world, head), 1, `${refusals} refusal(s): one review order for the newer head`);
    assert.equal(r.world.events.filter((e) => e.ev === 'review-record' && e.head === head).length, 1);
    merged(r);
  }
});

test('5: the send is a typed journal event with its own reason, counted by `orchestra fanout audit`; a round recorded without a send is journaled with why', async () => {
  const home = tmp();
  const reviews = (): number => readLoopState(home, RUN)?.tickets.T1?.reviews?.length ?? 0;
  const r = await runDummyLoop({ home, scenario: scenario([...AUTHOR, FIX], [LATE(['F1']), LATE(['F2']), { do: 'approve' }]), options: OPTS, wrap: unreachable(() => reviews() < 2) });
  const [, { head, read }] = early(r.world);
  const orders = journal(home).filter((e) => e.kind === 'order' && e.order === 'corrections');
  assert.deepEqual(orders.map((e) => [e.reason, e.head, e.current, e.findings]), [['replaced-head', read.slice(0, 12), head.slice(0, 12), ['F1', 'F2']]]);
  const json = runAudit([RUN, '--json'], auditDeps(home));
  assert.equal(json.code, 0, json.stderr);
  const s = (JSON.parse(json.stdout) as { summary: { orders: { replacedHead?: number }; unsentRounds?: unknown } }).summary;
  assert.equal(s.orders.replacedHead, 1);
  assert.deepEqual(s.unsentRounds, { total: 1, byWhy: { 'overtaken-by-newer-review': 1 } });
  const text = runAudit([RUN], auditDeps(home)).stdout;
  assert.match(text, /replaced head 1 corrections batch/);
  assert.match(text, /unsent rounds 1 review round\(s\) recorded with nothing sent: overtaken-by-newer-review 1/);
  assert.match(text, /round-not-sent — overtaken-by-newer-review \(review 1\)/, 'the ticket timeline says it too');
});

test('6: a crash between the send and the record resends, never loses', async () => {
  const home = tmp();
  const d = buildDummy({ home, run: RUN, scenario: plain() });
  let crashed = false;
  const fleet = { ...d.fleet, async wake(ws: string, text: string) { await d.fleet.wake(ws, text); if (!crashed && /^Corrections for /.test(text)) { crashed = true; throw new LoopKilled('killed after the wake'); } } };
  const deps = { home, run: RUN, caller: RUN, fleet, forge: d.forge, git: d.git, now: d.now, sleep: d.sleep, log: () => {}, options: { ...DEFAULT_OPTIONS, ...OPTS, plan: d.plan, tickets: ['T1'] } };
  await assert.rejects(runLoop(deps), /killed after the wake/);
  assert.equal(readLoopState(home, RUN)!.tickets.T1.rounds, undefined, 'killed before the record');
  const again = await runLoop(deps);
  assert.equal(again.exit, 0);
  assert.deepEqual(batches(d.world).map(ids), [['F1'], ['F1']]);
  assert.deepEqual(readLoopState(home, RUN)!.tickets.T1.rounds!.map((q) => [q.n, q.sent?.findings]), [[1, ['F1']]]);
});

test('7: MUST-FAIL — no finding recorded on a replaced head is left with no message and no journal line', async () => {
  const home = tmp();
  const r = await runDummyLoop({ home, scenario: scenario(AUTHOR, [LATE(['F1', 'F2']), { do: 'approve' }]), options: OPTS });
  const recorded = readLoopState(home, RUN)!.tickets.T1.reviews![0];
  assert.equal(recorded.head, early(r.world)[0].read, 'the finding was recorded on a replaced head');
  for (const f of recorded.findings) {
    assert.ok(batches(r.world).some((t) => ids(t).includes(f)), `${f}: no message`);
    assert.ok(journal(home).some((e) => e.kind === 'order' && (e.findings as string[] | undefined)?.includes(f)), `${f}: no journal line`);
  }
  assert.equal(recorded.findings.length, 2);
});
