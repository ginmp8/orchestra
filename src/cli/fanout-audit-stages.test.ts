// #1155 — `orchestra fanout audit`: where each ticket's time went, one test per acceptance criterion, through the verb. Journals come from the loop itself (dummy runs) or from a fixture shaped like the run the ticket was cut from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runAudit } from './fanout-audit.ts';
import type { FanoutDeps } from './fanout-state.ts';
import { parseScenario, runDummyLoop } from '../shared/fanout-loop-dummy.ts';
import { eventsFile, readEvents, type LoopEvent } from '../shared/fanout-loop-events.ts';
import { applyTicketPatch, newState, setPlan, stateFile, writeStateAtomic } from '../shared/fanout-state.ts';
import { ticketStages, type StagesSummary, type TicketStageSplit } from '../shared/fanout-audit-stages.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const FIXTURE = path.join(here, '..', 'shared', 'fanout-audit-fixtures', 'ci-waits-unsent-finding.jsonl');
const NOW = '2026-01-02T17:40:00.000Z';
type T = { after: (fn: () => void) => void };
const mkHome = (t: T): string => { const d = fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'fanout-stages-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const audit = (home: string, args: string[], now = NOW): string => {
  const r = runAudit(args, { env: { ORCHESTRA_HOME: home }, cwd: home, now: () => now } as unknown as FanoutDeps);
  assert.equal(r.code, 0, r.stderr);
  return r.stdout;
};
const split = (home: string, run: string, now = NOW): StagesSummary => (JSON.parse(audit(home, [run, '--json'], now)) as { summary: { stages: StagesSummary } }).summary.stages;
/** a journal put in place of a run's: what `audit` reads */
const journal = (t: T, lines: string[]): string => { const home = mkHome(t); const f = eventsFile(home, 'fx'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `${lines.join('\n')}\n`); return home; };
const fixtureLines = (): string[] => fs.readFileSync(FIXTURE, 'utf8').trim().split('\n');
/** run a dummy scenario through the real loop, which writes the journal the audit reads */
async function loopRun(t: T, name: string, options: { maxPasses?: number } = {}): Promise<{ home: string; run: string; events: LoopEvent[] }> {
  const home = mkHome(t);
  const scenario = parseScenario(JSON.parse(fs.readFileSync(path.join(here, '..', 'shared', 'fanout-loop-scenarios', `${name}.json`), 'utf8')));
  await runDummyLoop({ home, scenario, options: { stallMs: 30 * 60_000, maxPasses: options.maxPasses ?? 1500 } });
  const run = scenario.run ?? 'dummy-run';
  return { home, run, events: readEvents(eventsFile(home, run)).events };
}
const SCENARIOS = ['rts7', 'red-ci', 'slow-ci', 'changes-requested', 'open-point-deadlock', 'conflicting-sibling', 'park-cascade', 'reread-fixed-no-commit', 'pause-again', 'ci-missing-lost'];
const tenths = (x: number): number => Math.round(x * 10);
const sumOf = (x: TicketStageSplit): number => Object.values(x.minutes).reduce((a: number, v) => a + (v === 'unknown' ? 0 : v), 0);

/** every `stages` line of a text audit: its total and the figures after it */
const printed = (text: string): Array<{ total: number; figures: number[]; line: string }> => text.split('\n').filter((l) => /^ {2}stages {4}[\d.]+ min /.test(l)).map((line) => ({ line, total: Number(/stages\s+([\d.]+) min/.exec(line)![1]), figures: [...line.slice(line.indexOf(': ') + 2).matchAll(/ ([\d.]+)(?= ·|$)/g)].map((m) => Number(m[1])) }));
function assertAddUp(s: StagesSummary, events: LoopEvent[], name: string): void {
  for (const [id, x] of Object.entries(s.tickets)) {
    if (x.end !== 'merged') continue;
    const start = events.find((e) => e.kind === 'start' && e.ticket === id)!;
    const merge = events.find((e) => e.ticket === id && (e.kind === 'merge' || e.kind === 'adopt'))!;
    assert.deepEqual([x.from, x.to], [start.ts, merge.ts], `${name} ${id}: from its first start to its merge`);
    assert.equal(tenths(x.elapsedMin!), Math.round((Date.parse(merge.ts) - Date.parse(start.ts)) / 6000), `${name} ${id}: the elapsed time`);
    assert.equal(tenths(sumOf(x)), tenths(x.elapsedMin!), `${name} ${id}: stages add up to it`);
  }
}

test('criterion 1: per ticket, minutes writing / review / CI / corrections / waiting / merging add up to start → merge', async (t) => {
  let seen = 0;
  for (const name of SCENARIOS) {
    const { home, run, events } = await loopRun(t, name);
    const s = split(home, run);
    assertAddUp(s, events, name);
    for (const p of printed(audit(home, [run]))) { seen++; assert.equal(tenths(p.figures.reduce((a, b) => a + b, 0)), tenths(p.total), `${name}: ${p.line}`); }
  }
  assert.ok(seen >= 15, `printed stage lines: ${seen}`);
  const text = audit(journal(t, fixtureLines()), ['fx']);
  assert.match(text, /stages {4}130\.0 min start → merge: writing 30\.0 · in review 21\.0 · waiting for CI 59\.0 · in corrections 19\.0 · waiting on another ticket 0\.0 · merging 1\.0\n/);
});

test('criterion 2: stages that overlap count once, by the written rule', async (t) => {
  const home = journal(t, fixtureLines());
  const s = split(home, 'fx');
  const at = (id: string, hhmm: string): string => s.tickets[id]!.spans.find((p) => Date.parse(p.from) <= Date.parse(`2026-01-02T${hhmm}:00.000Z`) && Date.parse(`2026-01-02T${hhmm}:00.000Z`) < Date.parse(p.to))!.stage;
  assert.equal(at('10', '15:56'), 'corrections', 'a CI order while the review is still running: in corrections wins');
  assert.equal(at('10', '16:05'), 'waiting-ci', 'a CI wait while the review is owed: waiting for CI wins');
  assert.equal(at('10', '17:15'), 'waiting-ci', 'approved with its CI still running: not merging yet');
  assert.equal(at('11', '17:00'), 'waiting-ticket', 'no PR before the CONNECT: it waits on the other ticket');
  assert.equal(at('11', '17:20'), 'corrections', 'the CONNECT order while the PR is under review: in corrections wins');
  const events = readEvents(eventsFile(home, 'fx')).events;
  for (const [id, x] of Object.entries(s.tickets)) {
    assert.deepEqual(x.spans, ticketStages(events, id, NOW), 'the audit prints what ticketStages says');
    x.spans.forEach((p, i) => { assert.ok(Date.parse(p.to) > Date.parse(p.from)); if (i) assert.equal(p.from, x.spans[i - 1]!.to, `${id}: no gap, no overlap`); });
  }
  assert.match(audit(home, ['fx']), /overlap rule {2}writing = before the first candidate; then, when stages overlap, one counts: in corrections > waiting on another ticket > waiting for CI > merging > in review/);
});

test('criterion 3: a losses line per ticket — red CI re-runs, findings not sent, minutes blocked and by which', async (t) => {
  const text = audit(journal(t, fixtureLines()), ['fx']);
  assert.match(text, /losses {4}CI re-runs ended red 1 \(8\.0 min\) · findings recorded, not sent 1: dismissed-question \(review 3, sent 12\.0 min later\) · blocked by another ticket 0\.0 min\n/);
  assert.match(text, /losses {4}CI re-runs ended red 0 · findings recorded, not sent 0 · blocked by another ticket 93\.0 min \(10 93\.0\)\n/);
  const red = await loopRun(t, 'red-ci');
  const s = split(red.home, red.run);
  assert.ok(red.events.some((e) => e.kind === 'ci-rerun' && e.ticket === 'T1'));
  assert.ok(s.tickets.T1!.losses.ciRerunsRed >= 1, 'the loop re-ran the red and it ended red');
  const flaky = await loopRun(t, 'ci-flaky');
  assert.equal(Object.values(split(flaky.home, flaky.run).tickets).reduce((a, x) => a + x.losses.ciRerunsRed, 0), 0, 'a re-run that ended green is no loss');
});

test('criterion 4: the run summary has the same totals and names the ticket that blocked the others longest', async (t) => {
  const { home, run } = await loopRun(t, 'rts7');
  const s = split(home, run);
  const rows = Object.values(s.tickets);
  for (const st of Object.keys(s.total.minutes) as Array<keyof typeof s.total.minutes>) assert.equal(tenths(s.total.minutes[st] as number), tenths(rows.reduce((a, x) => a + (x.minutes[st] as number), 0)), st);
  assert.equal(tenths(s.total.losses.blockedMin), tenths(rows.reduce((a, x) => a + x.losses.blockedMin, 0)));
  const by = new Map<string, number>();
  for (const x of rows) for (const [k, v] of Object.entries(x.losses.blockedBy)) by.set(k, (by.get(k) ?? 0) + tenths(v));
  const [top, mins] = [...by].sort((a, b) => b[1] - a[1])[0]!;
  assert.deepEqual([s.longestBlocker!.ticket, tenths(s.longestBlocker!.minutes)], [top, mins]);
  assert.match(audit(home, [run]), new RegExp(`\\n {2}stages {8}ticket-minutes over ${rows.length} ticket\\(s\\): writing [\\d.]+[^\\n]*\\n {2}losses {8}CI re-runs[^\\n]*\\n {2}blocker {7}${top} blocked the others longest: ${(mins / 10).toFixed(1)} min`));
  assert.match(audit(journal(t, fixtureLines()), ['fx']), /blocker {7}10 blocked the others longest: 93\.0 min \(11\)/);
});

test('criterion 5: an unmerged ticket shows its stages up to now; a stage the journal cannot tell is unknown', (t) => {
  const home = journal(t, fixtureLines());
  const s = split(home, 'fx');
  assert.deepEqual([s.tickets['11']!.end, s.tickets['11']!.to, s.tickets['11']!.elapsedMin], ['open', NOW, 154]);
  assert.equal(split(home, 'fx', '2026-01-02T18:40:00.000Z').tickets['11']!.elapsedMin, 214, 'one hour later, one hour more');
  assert.match(audit(home, ['fx']), /154\.0 min start → now \(not merged\): writing 34\.0 · in review 11\.0/);
  const noStart = journal(t, fixtureLines().filter((l) => !l.includes('"kind":"start"')));
  const text = audit(noStart, ['fx']);
  assert.match(text, /stages {4}start unknown, start → merge: writing unknown · /);
  assert.equal(split(noStart, 'fx').tickets['10']!.elapsedMin, null);
});

test('criterion 6: journals written before this change still render', async (t) => {
  const { home, run, events } = await loopRun(t, 'rts7');
  // before the loop said its waits, its CI reads, or what a nomination follows
  const old = events.filter((e) => !['stall-wait-start', 'stall-wait-end', 'criteria-ci', 'pass', 'receipt', 'deliver'].includes(e.kind)).map((e) => { const { follows: _f, findings: _g, checks: _c, ...rest } = e; return rest; });
  fs.writeFileSync(eventsFile(home, run), `${old.map((e) => JSON.stringify(e)).join('\n')}\n`);
  const text = audit(home, [run]);
  assert.match(text, /in review [\d.]+ · waiting for CI unknown · /);
  assert.match(text, /RUN SUMMARY/);
  const bare = journal(t, [JSON.stringify({ kind: 'plan', reason: 'applied', ts: '2026-01-02T10:00:00.000Z' }), JSON.stringify({ kind: 'merge', ticket: 'T1', reason: 'x', ts: '2026-01-02T10:05:00.000Z' })]);
  assert.match(audit(bare, ['fx']), /TICKET T1\n[\s\S]*losses {4}/);
});

test('criterion 7: a journal shaped like the run of the ticket shows its CI waits and its unsent finding', (t) => {
  const s = split(journal(t, fixtureLines()), 'fx');
  const a = s.tickets['10']!;
  assert.equal(a.minutes['waiting-ci'], 59);
  assert.deepEqual(a.spans.filter((p) => p.stage === 'waiting-ci').map((p) => `${p.from.slice(11, 16)}-${p.to.slice(11, 16)}`), ['15:47-15:55', '16:01-16:12', '16:27-16:40', '16:43-16:55', '16:59-17:12', '17:14-17:16']);
  assert.deepEqual(a.losses.unsent, [{ id: 'dismissed-question', review: 3, sentAfterMin: 12, closedByReview: 5 }]);
});

test('criterion 8a (must fail): a stage sum different from the elapsed time', async (t) => {
  // seconds that do not divide into tenths of a minute: rounding each stage alone would drift from the total
  const shifted = fixtureLines().map((l, i) => l.replace(/:(\d\d)\.000Z/, (_m, sec: string) => `:${String((Number(sec) + (i % 9) * 7) % 60).padStart(2, '0')}.000Z`));
  const home = journal(t, shifted);
  for (const p of printed(audit(home, ['fx']))) assert.equal(tenths(p.figures.reduce((a, b) => a + b, 0)), tenths(p.total), p.line);
  for (const x of Object.values(split(home, 'fx').tickets)) assert.equal(tenths(sumOf(x)), tenths((Date.parse(x.to!) - Date.parse(x.from!)) / 60_000));
});

test('criterion 8b (must fail): an unknown stage printed as 0', (t) => {
  const noWaits = journal(t, fixtureLines().filter((l) => !l.includes('"kind":"stall-wait-')));
  const text = audit(noWaits, ['fx']);
  assert.doesNotMatch(text, /waiting for CI [\d.]+/, 'no figure at all for a stage that cannot be told');
  assert.equal((text.match(/waiting for CI unknown/g) ?? []).length, 3, 'both tickets and the run');
  assert.equal(split(noWaits, 'fx').tickets['10']!.minutes['waiting-ci'], 'unknown');
  // a ticket of the plan the journal never names: nothing about it is 0
  const home = journal(t, fixtureLines());
  let state = setPlan(newState('fx', { now: NOW, switches: { seatRecords: 'on' } as never }), ['10', '11', '12'], 'declare', NOW);
  for (const id of ['10', '11', '12']) state = applyTicketPatch(state, id, { dependsOn: [] }, NOW);
  writeStateAtomic(stateFile(home, 'fx'), state);
  assert.match(audit(home, ['fx', '--ticket', '12']), /TICKET 12 \[\w+\]\n {2}\(no event\)\n {2}stages {4}unknown — the journal holds no time for this ticket\n {2}losses {4}unknown\n/);
  assert.ok(Object.values(split(home, 'fx').tickets['12']!.minutes).every((v) => v === 'unknown'));
});

// ── the pre-review's cases: one journal per rule, minutes from 10:00 ───────────────────────────────────────────────
const at = (min: number): string => new Date(Date.parse('2026-01-02T10:00:00.000Z') + min * 60_000).toISOString();
const line = (min: number, kind: string, o: Record<string, unknown> = {}): string => JSON.stringify({ kind, ticket: 'T', reason: 'r', pass: 1, step: 'deliver', ...o, ts: at(min) });
const candidate = [line(0, 'start'), line(10, 'pr-open', { head: 'h1', pr: 1 }), line(10, 'stall-wait-start', { reason: 'review', wait: 'review:T:h1' })];
const merged = (min: number, head = 'h1'): string => line(min, 'merge', { head, pr: 1 });
const walk = (t: T, lines: string[], now = 1000): TicketStageSplit => split(journal(t, lines), 'fx', at(now)).tickets.T!;

test('a red CI after the approval is corrections then waiting for CI, never merging', (t) => {
  const x = walk(t, [...candidate, line(11, 'order', { order: 'ci', checks: ['tests'] }), line(12, 'record', { head: 'h1', verdict: 'approve' }), line(13, 'deliver-refused', { reason: 'ci-red', head: 'h1' }), line(100, 'head', { head: 'h2' }), merged(101, 'h2')]);
  assert.deepEqual([x.minutes.corrections, x.minutes.merging], [89, 0]);
  const y = walk(t, [...candidate, line(12, 'record', { head: 'h1', verdict: 'approve' }), line(13, 'deliver-refused', { reason: 'ci-red', head: 'h1' }), merged(60)]);
  assert.deepEqual([y.minutes['waiting-ci'], y.minutes.merging], [47, 1]);
  const z = walk(t, [...candidate, line(12, 'record', { head: 'h1', verdict: 'approve' }), line(13, 'criteria-ci', { reason: 'reread-asked', head: 'h1' }), line(40, 'record', { head: 'h1', verdict: 'approve' }), merged(41)]);
  assert.deepEqual([z.minutes.review, z.minutes.merging], [29, 2]);
  const w = walk(t, [...candidate, line(12, 'record', { head: 'h1', verdict: 'approve' }), line(13, 'criteria-ci', { reason: 'unverifiable', head: 'h1' }), line(30, 'criteria-ci', { reason: 'read', head: 'h1' }), merged(31)]);
  assert.deepEqual([w.minutes['waiting-ci'], w.minutes.merging], [17, 2]);
});

test('a CI wait past its bound still counts: the CI is still running', (t) => {
  const x = walk(t, [...candidate, line(11, 'record', { head: 'h1', verdict: 'approve' }), line(11, 'stall-wait-start', { reason: 'ci', wait: 'ci:T:h1' }), line(41, 'skip', { reason: 'wait-expired', wait: 'ci:T:h1' }), merged(100)]);
  assert.deepEqual([x.minutes['waiting-ci'], x.minutes.merging], [89, 0]);
});

test('a loop ended by the reaper stops the clock; a `state set` to dropped ends the ticket', (t) => {
  const x = walk(t, [line(0, 'start'), line(20, 'end', { ticket: undefined, phase: 'release', step: 'reaper', pass: null })]);
  assert.deepEqual([x.minutes.writing, x.minutes.unknown], [20, 980]);
  const y = walk(t, [...candidate, line(20, 'command', { status: 'dropped', pass: null })]);
  assert.deepEqual([y.end, y.to, y.minutes.review], ['dropped', at(20), 10]);
});

test('findings still unsent when the ticket parks or the loop ends are counted; a pause exit is not an end', (t) => {
  const rec = line(12, 'record', { head: 'h1', verdict: 'changes-requested', review: 1, findings: ['a:MAJOR:fix', 'b:MINOR:fix'] });
  const end = (exit: number): string => line(14, 'end', { ticket: undefined, phase: 'exit', exit });
  assert.deepEqual(walk(t, [...candidate, rec, line(13, 'park', { reason: 'disagreement' })]).losses.unsent.map((u) => u.id), ['a', 'b']);
  assert.deepEqual(walk(t, [...candidate, rec, end(3)]).losses.unsent.map((u) => u.id), ['a', 'b']);
  assert.equal(walk(t, [...candidate, rec, end(4)]).losses.unsent.length, 0);
});

test('a check re-run again was still red: each one counts, and their minutes do not overlap', (t) => {
  const rerun = (min: number): string => line(min, 'ci-rerun', { reason: 'pause-backoff', pr: 1, checks: ['tests'] });
  const x = walk(t, [...candidate, rerun(12), rerun(14), rerun(19), line(29, 'order', { order: 'ci', checks: ['tests'] })]);
  assert.deepEqual([x.losses.ciRerunsRed, x.losses.ciRerunsRedMin], [3, 17]);
});

test('an approval held then lifted by a person is not corrections', (t) => {
  const x = walk(t, [...candidate, line(12, 'record', { head: 'h1', verdict: 'approve' }), line(13, 'approval-held', { reason: 'blocking-minors', head: 'h1' }), line(14, 'command', { decided: ['a'], pass: null }), line(14, 'stall-wait-start', { reason: 'ci', wait: 'ci:T:h1' }), merged(44)]);
  assert.deepEqual([x.minutes.corrections, x.minutes['waiting-ci']], [1, 30]);
});

test('criterion 8b: a journal that never saw the ticket work says unknown for every stage, not 0', (t) => {
  const home = journal(t, [line(0, 'command', { status: 'started', pass: null }), line(60, 'command', { status: 'merged', pass: null })]);
  let state = setPlan(newState('fx', { now: NOW, switches: { seatRecords: 'on' } as never }), ['T'], 'declare', NOW);
  state = applyTicketPatch(applyTicketPatch(state, 'T', { dependsOn: [] }, NOW), 'T', { status: 'merged' }, NOW);
  writeStateAtomic(stateFile(home, 'fx'), state);
  const text = audit(home, ['fx']);
  assert.match(text, /writing unknown · in review unknown · waiting for CI unknown · in corrections unknown · waiting on another ticket unknown · merging unknown · unknown 60\.0\n {2}losses .* blocked by another ticket unknown\n/);
  assert.doesNotMatch(text, /(writing|in review|waiting for CI|in corrections|another ticket|merging) 0\.0/);
});

// ── review round 1 ────────────────────────────────────────────────────────────────────────────────────────────────
/** a dummy scenario, patched, through the real loop */
async function patchedRun(t: T, name: string, patch: (s: any) => void): Promise<{ home: string; run: string; events: LoopEvent[] }> {
  const home = mkHome(t);
  const json = JSON.parse(fs.readFileSync(path.join(here, '..', 'shared', 'fanout-loop-scenarios', `${name}.json`), 'utf8'));
  patch(json);
  const scenario = parseScenario(json);
  await runDummyLoop({ home, scenario, options: { stallMs: 30 * 60_000, maxPasses: 1500 } });
  const run = scenario.run ?? 'dummy-run';
  return { home, run, events: readEvents(eventsFile(home, run)).events };
}
const spansOf = (x: TicketStageSplit, stage: string): string[] => x.spans.filter((p) => p.stage === stage).map((p) => `${p.from.slice(11, 16)}-${p.to.slice(11, 16)}`);

test('an approved ticket behind an unmerged upstream is waiting on it, also on a later head', async (t) => {
  const r = await patchedRun(t, 'upstream-moves', (s) => { s.timing.ciMs = 2_400_000; s.agents.T1.implementer.push({ do: 'fix', afterMs: 900_000 }); s.agents.T2.implementer.push({ do: 'connect' }); });
  const x = split(r.home, r.run).tickets.T2!;
  const approve = r.events.filter((e) => e.kind === 'record' && e.ticket === 'T2').at(-1)!.ts;
  const merge = r.events.find((e) => e.kind === 'merge' && e.ticket === 'T1')!.ts;
  const last = x.spans.filter((p) => p.stage === 'waiting-ticket').at(-1)!;
  assert.deepEqual([last.from, last.to, last.by], [approve, merge, 'T1']);
  assert.ok(x.spans.every((p) => p.stage !== 'merging' || p.from >= merge), 'never merging while the upstream is unmerged');
  assert.ok(x.losses.blockedBy.T1! >= (Date.parse(merge) - Date.parse(approve)) / 60_000);
  // an old journal that never said `upstream-unmerged`: the connect order and the upstream's merge line are enough
  const old = journal(t, r.events.filter((e) => e.reason !== 'upstream-unmerged').map((e) => JSON.stringify(e)));
  assert.deepEqual(spansOf(split(old, 'fx').tickets.T2!, 'waiting-ticket'), spansOf(x, 'waiting-ticket'));
});

test('a re-run that turns green with no flaky line stops counting as waiting for CI', async (t) => {
  const r = await patchedRun(t, 'ci-env', (s) => { s.agents = { T1: { reviewer: [{ do: 'approve', afterMs: 2_400_000 }] } }; });
  const lift = r.events.find((e) => e.kind === 'lift')!.ts;
  const approve = r.events.find((e) => e.kind === 'record' && e.ticket === 'T1')!.ts;
  const inReview = split(r.home, r.run).tickets.T1!.spans.filter((p) => p.stage === 'review').at(-1)!;
  assert.deepEqual([inReview.from, inReview.to], [lift, approve]);
  // the loop says the green of a check it blamed on the environment
  assert.ok(r.events.some((e) => e.kind === 'skip' && e.reason === 'ci-rerun-green'));
  const x = walk(t, [...candidate, line(12, 'ci-rerun', { reason: 'environment', pr: 1, checks: ['tests'] }), line(20, 'skip', { reason: 'ci-rerun-green', pr: 1, checks: ['tests'] }), line(50, 'record', { head: 'h1', verdict: 'approve' }), merged(51)]);
  assert.deepEqual([x.minutes['waiting-ci'], x.minutes.review, x.losses.ciRerunsRed], [8, 32, 0]);
});

test('a CI wait open when the loop exited is not carried into the next loop', (t) => {
  const x = walk(t, [...candidate, line(11, 'stall-wait-start', { reason: 'ciwait', wait: 'ciwait:T:h1' }), line(20, 'end', { ticket: undefined, phase: 'exit', exit: 4 }), line(30, 'review-brief', { head: 'h1' }), line(90, 'record', { head: 'h1', verdict: 'approve' }), merged(91)]);
  assert.deepEqual([x.minutes['waiting-ci'], x.minutes.review], [9, 61]);
});

test('a crashed loop, which writes only the release line, stops the clock', (t) => {
  const x = walk(t, [...candidate, line(20, 'end', { ticket: undefined, phase: 'release', step: 'finish', exit: 1 })]);
  assert.deepEqual([x.minutes.review, x.minutes.unknown], [10, 980]);
});

test('a red sent with its re-run is corrections only once the re-run confirms it (#1151)', (t) => {
  const told = [...candidate, line(12, 'ci-rerun', { reason: 'red-first-time', pr: 1, checks: ['a', 'b'] }), line(12, 'order', { order: 'ci', reason: 'ci-red-rerunning', checks: ['a', 'b'] })];
  const green = walk(t, [...told, line(20, 'flaky', { checks: ['a', 'b'] }), line(20, 'order', { order: 'ci-flaky', reason: 'ci-red-cleared', checks: ['a', 'b'] }), line(30, 'record', { head: 'h1', verdict: 'approve' }), merged(31)]);
  assert.deepEqual([green.minutes.corrections, green.minutes['waiting-ci'], green.minutes.review, green.losses.ciRerunsRed], [0, 8, 12, 0]);
  const red = walk(t, [...told, line(20, 'order', { order: 'ci-flaky', reason: 'ci-red-cleared', checks: ['a'] }), line(20, 'flaky', { checks: ['a'] }), line(20, 'skip', { reason: 'ci-red-already-told', head: 'h1', checks: ['b'] }), line(50, 'head', { head: 'h2' }), merged(51, 'h2')]);
  assert.deepEqual([red.minutes['waiting-ci'], red.minutes.corrections, red.losses.ciRerunsRed, red.losses.ciRerunsRedMin], [8, 30, 1, 8]);
});

test('the loop tells a red with its re-run: nothing is red until the re-run confirms it', async (t) => {
  for (const [name, confirmedBy, red] of [['ci-flaky', 'flaky', 0], ['red-ci', 'skip', 1]] as const) {
    const r = await loopRun(t, name);
    const rerun = r.events.find((e) => e.kind === 'ci-rerun' && e.ticket === 'T1')!.ts;
    assert.ok(r.events.some((e) => e.kind === 'order' && e.reason === 'ci-red-rerunning' && e.ts === rerun), `${name}: the loop told the author with the re-run`);
    const end = r.events.find((e) => e.ticket === 'T1' && e.kind === confirmedBy && (confirmedBy === 'flaky' || e.reason === 'ci-red-already-told'))!.ts;
    const x = split(r.home, r.run).tickets.T1!;
    assert.deepEqual([x.losses.ciRerunsRed, x.losses.ciRerunsRedMin], [red, red * (Date.parse(end) - Date.parse(rerun)) / 60_000], name);
    assert.ok(x.spans.some((p) => p.stage === 'waiting-ci' && p.from === rerun && p.to === end), `${name}: waiting for CI while the re-run runs`);
    assert.ok(x.spans.every((p) => p.stage !== 'corrections' || p.from >= end), `${name}: no correction before the re-run ends`);
  }
});
