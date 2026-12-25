// #612 — the no-agent pane's pure half: the log filter / tail, the journal → ticket rows fold, the dashboard counts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ago, boardView, emptyBoard, filterLog, foldEvent, foldJournal, lineTone, parsePlanTitles, parseParkReason, parseRunReport, ticketLabel, shortTurn, splitStamp, type JournalEvent } from './noagent-pane.ts';

const T = (n: number): string => `2026-12-15T00:${String(n).padStart(2, '0')}:00.000Z`;
const fold = (evs: JournalEvent[]) => { const b = emptyBoard(); for (const e of evs) foldEvent(b, e); return b; };

test('filterLog hides Chromium noise and counts it, keeps order, most recent last', () => {
  const text = ['ok one', '[1:ERROR:ozone_platform_x11.cc] Missing X server', 'ERR: boom', 'ok two', 'Display.cpp:1 x', 'EGL bad', 'viz_main', 'GPU stall', 'gl_display', 'gl_ozone', '', 'ok three'].join('\n');
  const v = filterLog(text, false);
  assert.deepEqual(v.lines, ['ok one', 'ok two', 'ok three']);
  assert.equal(v.hidden, 8);
  assert.equal(v.cut, false);
});

test('filterLog: a cut window drops its partial first line; the tail keeps only the last `max` visible lines', () => {
  const v = filterLog('rtial line\na\nb\nc\nd', true, 2);
  assert.deepEqual(v.lines, ['c', 'd']);
  assert.equal(v.cut, true);
  assert.deepEqual(filterLog('x\ny', false, 5).lines, ['x', 'y']);
});

test('splitStamp / lineTone', () => {
  assert.deepEqual(splitStamp('2026-12-15T00:14:49.045Z pass 98 start'), { t: new Date('2026-12-15T00:14:49.045Z').toLocaleTimeString('en-GB'), rest: 'pass 98 start' });
  assert.deepEqual(splitStamp('no stamp'), { t: '', rest: 'no stamp' });
  assert.equal(lineTone('904 merged PR 907'), 'ok');
  assert.equal(lineTone('gh run view failed'), 'err');
  assert.equal(lineTone('pass 98 took 3s'), 'dim');
  assert.equal(lineTone('stalled 896'), 'warn');
  assert.equal(lineTone('pass 11 state — 1159 started@none waits implementing 43bb2318 · 2 merged or parked'), 'dim'); // it read as a success, green, on every pass
  assert.equal(lineTone('reviewer reads 901'), '');
});

test('the fold: a ticket walks planned → coding → CI running → merged; PR from pr-open, kept by merge', () => {
  const b = fold([
    { kind: 'plan', reason: 'plan-accepted', tickets: ['A', 'B', 'C'], ts: T(0) },
    { kind: 'start', ticket: 'A', actor: 'aaaaaaaa-1111-2222-3333-444444444444', ts: T(1) },
    { kind: 'state', ticket: 'A', status: 'started', why: 'has no candidate', turn: 'the implementer aaaaaaaa-1111-2222-3333-444444444444', ts: T(2) },
  ]);
  assert.equal(b.rows.A.state, 'coding');
  assert.equal(b.rows.A.turn, 'implementer aaaaaaaa');
  assert.equal(b.rows.A.why, 'has no candidate');
  assert.equal(b.rows.B.state, 'planned');
  foldEvent(b, { kind: 'nominate', ticket: 'A', ts: T(3) });
  foldEvent(b, { kind: 'pr-open', ticket: 'A', pr: 907, ts: T(4) });
  assert.equal(b.rows.A.state, 'ci');
  assert.equal(b.rows.A.pr, 907);
  assert.equal(b.rows.A.since, T(3), 'pr-open does not restart the clock of a ticket already handed in');
  foldEvent(b, { kind: 'merge', ticket: 'A', pr: 907, ts: T(5) });
  assert.equal(b.rows.A.state, 'merged');
  assert.equal(b.rows.A.since, T(5));
  assert.equal(b.rows.A.turn, '');
  foldEvent(b, { kind: 'state', ticket: 'A', status: 'nominated', why: 'late periodic', turn: 'the reviewer x', ts: T(6) });
  assert.equal(b.rows.A.state, 'merged', 'a merged ticket never goes back');
});

test('since moves when the ticket changes state or hands the turn over — not when only the parenthesis changes', () => {
  const b = fold([
    { kind: 'state', ticket: 'A', status: 'nominated', why: 'w', turn: 'the reviewer r1 (reading)', ts: T(1) },
    { kind: 'state', ticket: 'A', status: 'nominated', why: 'w', turn: 'the reviewer r1 (still reading)', ts: T(2) },
  ]);
  assert.equal(b.rows.A.since, T(1));
  foldEvent(b, { kind: 'state', ticket: 'A', status: 'nominated', why: 'w', turn: 'the implementer i1 (red: suite)', ts: T(3) });
  assert.equal(b.rows.A.since, T(3));
});

test('park / unpark, adopt merged-on-forge, errors (retried vs all), pass, end, and the reset of a fresh state', () => {
  const b = fold([
    { kind: 'plan', reason: 'plan-accepted', tickets: ['A', 'B'], ts: T(0) },
    { kind: 'park', ticket: 'A', reason: 'deadline', ts: T(1) },
    { kind: 'park', ticket: 'B', reason: 'manual-park', detail: 'ticket design', ts: T(1) },
    { kind: 'error', reason: 'port-error-retried', label: 'A ci-preread', ts: T(2) },
    { kind: 'error', reason: 'host-pause-unreadable', ts: T(2) },
    { kind: 'pass', pass: 7, ts: T(2) },
  ]);
  assert.equal(b.rows.A.state, 'parked');
  assert.equal(b.rows.B.why, 'ticket design');
  assert.equal(b.errors, 2);
  assert.equal(b.retried, 1);
  assert.equal(b.passes, 7);
  foldEvent(b, { kind: 'unpark', ticket: 'A', ts: T(3) });
  assert.equal(b.rows.A.state, 'coding');
  foldEvent(b, { kind: 'adopt', ticket: 'B', reason: 'merged-on-forge', pr: 12, ts: T(3) });
  assert.deepEqual([b.rows.B.state, b.rows.B.pr], ['merged', 12]);
  foldEvent(b, { kind: 'adopt', ticket: 'A', reason: 'branch-twin', ts: T(3) });
  assert.equal(b.rows.A.state, 'coding', 'only an adoption of a merged PR merges');
  foldEvent(b, { kind: 'end', phase: 'settled', reason: 'every-ticket-settled', exit: 0, merged: 2, parked: 0, ts: T(4) });
  foldEvent(b, { kind: 'end', phase: 'exit', reason: 'exit', exit: 0, passes: 7, ts: T(4) });
  foldEvent(b, { kind: 'end', phase: 'release', reason: 'exit', exit: 3, ts: T(4) });
  assert.deepEqual(b.end, { at: T(4), exit: 0, merged: 2, parked: 0, reason: 'every-ticket-settled', pass: null });
  foldEvent(b, { kind: 'pass', pass: 8, ts: T(5) });
  assert.equal(b.end, null, 'a later pass = the run is on again');
  foldEvent(b, { kind: 'plan', reason: 'state-initialised', ts: T(6) });
  assert.deepEqual(b.order, [], 'a fresh state forgets the rows of the run before it');
});

test('foldJournal: reads lines, counts the ones that do not parse, ignores unknown kinds', () => {
  const b = emptyBoard();
  const bad = foldJournal(b, [JSON.stringify({ kind: 'start', ticket: 'A', ts: T(1) }), '{"kind":"sta', 'null', JSON.stringify({ kind: 'weird', ticket: 'Z', ts: T(1) }), ''].join('\n'));
  assert.equal(bad, 2);
  assert.deepEqual(b.order, ['A']);
});

test('boardView: titles, sort (coding, in review, planned, parked, merged; stable) and the tiles', () => {
  const b = fold([
    { kind: 'plan', reason: 'plan-accepted', tickets: ['1', '2', '3', '4', '5', '6'], ts: T(0) },
    { kind: 'merge', ticket: '1', pr: 10, ts: T(1) },
    { kind: 'start', ticket: '2', ts: T(1) },
    { kind: 'review-brief', ticket: '2', ts: T(1) },
    { kind: 'state', ticket: '3', status: 'started', why: '', turn: '', ts: T(1) },
    { kind: 'state', ticket: '4', status: 'started', why: '', turn: '', ts: T(1) },
    { kind: 'park', ticket: '5', reason: 'deadline', ts: T(1) },
    { kind: 'error', reason: 'x-retried', ts: T(1) },
  ]);
  const v = boardView(b, { '1': 'one', '3': 'three' });
  assert.deepEqual(v.rows.map((r) => r.ticket), ['3', '4', '2', '6', '5', '1']);
  assert.deepEqual(v.rows.map((r) => r.title), ['three', '', '', '', '', 'one']);
  assert.deepEqual([v.total, v.merged, v.inReview, v.inProgress, v.parked, v.retried], [6, 1, 1, 2, 1, 1]);
});

test('parsePlanTitles tolerates garbage', () => {
  assert.deepEqual(parsePlanTitles('{"tickets":[{"id":"A","title":"a"},{"id":7,"title":"x"},{"id":"B"}]}'), { A: 'a' });
  assert.deepEqual(parsePlanTitles('not json'), {});
  assert.deepEqual(parsePlanTitles('{"tickets":3}'), {});
});

test('shortTurn / ago', () => {
  assert.equal(shortTurn('the implementer f7baa7a0-ab24-4408-8445-9f992a7f6857 (red: suite)'), 'implementer f7baa7a0 (red: suite)');
  assert.equal(shortTurn('CI / the forge (the loop merges when green)'), 'CI / the forge (the loop merges when green)');
  const now = '2026-12-15T12:00:00.000Z';
  assert.equal(ago('2026-12-15T11:59:30.000Z', now), '30 s');
  assert.equal(ago('2026-12-15T11:30:00.000Z', now), '30 min');
  assert.equal(ago('2026-12-15T08:53:00.000Z', now), '3 h 07');
  assert.equal(ago('2026-12-10T12:00:00.000Z', now), '5 d');
  assert.equal(ago(null, now), '');
  assert.equal(ago('2026-12-15T13:00:00.000Z', now), '0 s', 'a clock skew never prints a negative');
});

test('every transition the loop and the verbs journal moves the row the way the state moved the ticket', () => {
  const b = fold([
    { kind: 'plan', reason: 'plan-accepted', tickets: ['A', 'B', 'C', 'D', 'E'], ts: T(0) },
    { kind: 'park', ticket: 'B', reason: 'upstream-parked', cause: 'upstream', upstream: 'A', by: 'cascade', detail: 'blocked by A', ts: T(1) },
    { kind: 'adopt', ticket: 'A', reason: 'merged-outside-the-loop', ts: T(1) }, // reconcile at a (re)start finds a merge made by hand
    { kind: 'command', ticket: 'C', reason: 'state-set', keys: ['status', 'mergedAccepted'], status: 'merged', ts: T(1) }, // state set --status merged --accept-merged
    { kind: 'drop', ticket: 'D', reason: 'nothing-to-change-verified', ts: T(1) },
    { kind: 'reopen', ticket: 'B', reason: 'refused', pr: 3, ts: T(2) },
    { kind: 'start', ticket: 'E', actor: 'e1e1e1e1-0000-0000-0000-000000000000', ts: T(1) },
  ]);
  assert.deepEqual(['A', 'B', 'C', 'D', 'E'].map((t) => b.rows[t].state), ['merged', 'parked', 'merged', 'dropped', 'coding']);
  assert.equal(b.rows.B.why, 'blocked by A');
  foldEvent(b, { kind: 'park', ticket: 'D', reason: 'deadline', ts: T(3) });
  assert.equal(b.rows.D.state, 'dropped', 'dropped is final, like merged');
  foldEvent(b, { kind: 'unpark', ticket: 'B', reason: 'upstream-released', by: 'cascade', ts: T(3) });
  assert.equal(b.rows.B.state, 'coding');
});

test('the pass that ends the run closes with its own `pass` event AFTER `end settled`: the counts stay; the next pass of a run led again clears them', () => {
  const b = fold([
    { kind: 'plan', reason: 'plan-accepted', tickets: ['A'], ts: T(0) },
    { kind: 'merge', ticket: 'A', pr: 1, ts: T(1) },
    { kind: 'end', phase: 'settled', reason: 'every-ticket-settled', exit: 0, merged: 1, parked: 0, pass: 35, ts: T(2) },
    { kind: 'pass', pass: 35, step: 'pass-end', ts: T(2) },
    { kind: 'end', phase: 'exit', reason: 'exit', exit: 0, passes: 35, pass: 35, ts: T(2) },
  ]);
  assert.deepEqual([b.end?.merged, b.end?.parked], [1, 0]);
  foldEvent(b, { kind: 'pass', pass: 1, ts: T(9) });
  assert.equal(b.end, null);
});

test('after the run ended, nobody has the turn: the loop-only line of a row still open is blank (a row parked behind an upstream is parked, not « waits for CONNECT »)', () => {
  const b = fold([
    { kind: 'plan', reason: 'plan-accepted', tickets: ['A', 'B'], ts: T(0) },
    { kind: 'state', ticket: 'A', status: 'started', why: 'is not nominated (no PR)', turn: 'waits for CONNECT from B (not reviewed yet)', ts: T(1) },
    { kind: 'state', ticket: 'B', status: 'started', why: 'w', turn: 'the implementer b1b1b1b1-0000-0000-0000-000000000000', ts: T(1) },
    { kind: 'end', phase: 'exit', reason: 'exit', exit: 1, passes: 3, ts: T(2) },
  ]);
  assert.deepEqual([b.rows.A.turn, b.rows.B.turn], ['', '']);
  assert.equal(b.rows.A.why, 'is not nominated (no PR)', 'a fact about the ticket stays');
});

test('a journal of the build before the cascade events: `end settled` says parked 2, one row folds parked → the one open row is the missing park (counts add up); anything else is not guessed', () => {
  const evs = [
    { kind: 'plan', reason: 'plan-accepted', tickets: ['A', 'B', 'C'], ts: T(0) },
    { kind: 'merge', ticket: 'C', pr: 9, ts: T(1) },
    { kind: 'state', ticket: 'B', status: 'started', why: 'is not nominated (no PR)', turn: 'waits for CONNECT from A (not reviewed yet)', ts: T(1) },
    { kind: 'park', ticket: 'A', reason: 'same-situation', cause: 'situation', ts: T(2) },
    { kind: 'end', phase: 'settled', reason: 'every-ticket-settled', exit: 3, merged: 1, parked: 2, ts: T(3) },
  ];
  const b = fold(evs);
  assert.deepEqual(['A', 'B', 'C'].map((t) => b.rows[t].state), ['parked', 'parked', 'merged']);
  assert.equal(boardView(b, {}).parked, 2);
  assert.equal(b.rows.B.turn, '');
  const wrong = fold(evs.map((e) => (e.kind === 'end' ? { ...e, parked: 1 } : e))); // 1 parked + 1 merged = 2 of 3: the counts do not say what B is
  assert.equal(wrong.rows.B.state, 'coding');
});

const REPORT_LINE = JSON.stringify({ exit: 0, passes: 46, report: { run: 'r1', merged: ['A', 'B'], parked: [], dropped: [], unfinished: [], irreversible: [], choices: [
  { n: 10, ticket: 'A', question: 'Send a real email?', rule: 'reversible-default', answer: 'irreversible: never ran it (fail closed)', pr: 183, branch: 'impl-A' },
  { n: 1, ticket: 'B', question: 'q1', rule: 'reversible-default', answer: 'refuse to start (fail closed)', pr: 186, branch: 'impl-B' },
  { n: 5, ticket: 'A', question: 'q5', rule: 'reversible-default', answer: 'a5', pr: 183, branch: 'impl-A' },
  { n: 2, ticket: 'B', question: 'q2', rule: 'reversible-default', answer: 'a2', pr: 186, branch: 'impl-B' },
] } });

test('parseRunReport: the closing JSON line → counts, the irreversible choices apart, the others grouped by ticket', () => {
  const r = parseRunReport(REPORT_LINE)!;
  assert.equal(r.exit, 0);
  assert.equal(r.passes, 46);
  assert.deepEqual(r.merged, ['A', 'B']);
  assert.deepEqual(r.irreversible.map((c) => [c.n, c.answer]), [[10, 'never ran it (fail closed)']]);
  assert.equal(r.choiceCount, 3);
  assert.deepEqual(r.choices.map((g) => [g.ticket, g.pr, g.items.map((c) => c.n)]), [['B', 186, [1, 2]], ['A', 183, [5]]]);
  assert.equal(r.raw, REPORT_LINE);
  for (const not of ['', 'run over (exit 0)', '{"exit":0}', '{"exit":0,"report":{"merged":"x"}}', '{"exit":0,"passes":1,"report":{', '{"kind":"end","exit":0}']) assert.equal(parseRunReport(not), null, not);
  const parked = parseRunReport(JSON.stringify({ exit: 3, passes: 2, reason: 'settled', report: { merged: [], parked: [{ ticket: 'C', cause: 'ci', reason: 'red twice' }], dropped: ['D'], unfinished: ['E'] } }))!;
  assert.deepEqual([parked.exit, parked.reason, parked.parked, parked.dropped, parked.unfinished, parked.choiceCount], [3, 'settled', [{ ticket: 'C', cause: 'ci', reason: 'red twice', parts: null }], ['D'], ['E'], 0]);
});

test('filterLog lifts the closing report out of the lines; a pass printed after it drops it; « 0 parked » is not an error', () => {
  const v = filterLog(`[pass 46] end: every ticket merged\n${REPORT_LINE}\nmerged 2 (A, B) · parked 0 · choices 4`, false);
  assert.deepEqual(v.lines, ['[pass 46] end: every ticket merged', 'merged 2 (A, B) · parked 0 · choices 4']);
  assert.equal(v.report?.merged.length, 2);
  assert.equal(v.hidden, 0);
  assert.equal(filterLog(`${REPORT_LINE}\n[pass 47] woken`, false).report, null);
  assert.equal(filterLog(`${REPORT_LINE}\n2026-12-15T00:14:49.045Z pass 47 start (mail)`, false).report, null);
  assert.equal(filterLog('a\nb', false).report, null);
  assert.equal(lineTone('fanout run r1: 3 merged, 0 parked'), '');
  assert.equal(lineTone('merged 2 (A, B) · parked 0 · choices 4'), 'ok');
  assert.equal(lineTone('fanout run r1: 1 merged, 2 parked'), 'err');
  assert.equal(lineTone('X parked behind Y'), 'err');
  assert.equal(lineTone('10 parked'), 'err');
});

test('parseParkReason cuts the loop\'s deadline park into its parts; any other reason stays whole', () => {
  const cut = 'x'.repeat(160);
  assert.deepEqual(parseParkReason('silent 21 min in state « nominated-read »: loop owes it — read the head the implementer nominated; last statement: implementer said « 940: blocked — Nothing to change; it is done »'),
    { what: 'Silent 21 min in state « nominated-read »', actor: 'loop', owes: 'read the head the implementer nominated', statementBy: 'implementer', statement: '940: blocked — Nothing to change; it is done' });
  assert.deepEqual(parseParkReason('silent 40 min in state « review »: reviewer 1a2b3c4d owes it — a verdict; last statement: last review 2 of abcdef012345: changes'),
    { what: 'Silent 40 min in state « review »', actor: 'reviewer 1a2b3c4d', owes: 'a verdict', statementBy: '', statement: 'last review 2 of abcdef012345: changes' });
  assert.equal(parseParkReason(`silent 5 min in state « s »: loop owes it — o; last statement: implementer said « ${cut} »`)?.statement, `${cut}…`); // the unmarked cut of an older loop
  assert.equal(parseParkReason('the suite stayed red after 2 re-deliveries'), null);
  assert.equal(parseParkReason('blocked by 940'), null);
  assert.deepEqual([ticketLabel('940'), ticketLabel('NMC-7559'), ticketLabel('T1')], ['#940', 'NMC-7559', 'T1']);
});

test('a ticket held for memory at its first start reads its real state from the pass line, before any `state` event', () => {
  const b = emptyBoard();
  const ts = (m: number) => `2026-12-25T18:0${m}:00.000Z`;
  const pass = (m: number, turn: string) => foldEvent(b, { kind: 'pass', pass: m, ts: ts(m), tickets: [`B started@aaaaaaaa waits ${turn}`] });
  foldEvent(b, { kind: 'plan', reason: 'accepted', tickets: ['A', 'B'], ts: ts(0) });
  foldEvent(b, { kind: 'hold', ticket: 'B', reason: 'admission', ts: ts(1) });
  pass(2, 'start');
  assert.equal(b.rows.B.state, 'planned');
  pass(3, 'connect-wait A');
  assert.deepEqual([b.rows.B.state, b.rows.B.waitsFor, b.rows.A.state], ['waiting', ['A'], 'planned']);
});
