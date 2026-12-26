// #1212 — the several-messages rig: one test per acceptance criterion, over Orchestra's real session path + the real `claude` CLI against the fake API (zero tokens).
//   node scripts/session-budget/turn-messages.mjs
// Criterion 6 (a contradiction is reported on the spec issue) is an action on GitHub: no executable test.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { runTurnMessagesArm, runInflightArm, ensureBuilt } from './harness.mjs';

const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
ensureBuilt(repo);

// Every arm is its own contained process: they all start at once, PARALLEL at a time, and each test reads the ones it judges.
const PARALLEL = 3;
let running = 0;
const waiting = [];
async function slot(run) {
  while (running >= PARALLEL) await new Promise((r) => waiting.push(r));
  running++;
  try { return await run(); } finally { running--; waiting.shift()?.(); }
}
function arms(run, key, names) {
  const started = new Map(names.map((name) => [name, slot(() => run({ repo, arm: name, timeoutMs: 120_000 }))]));
  return async (name) => {
    const res = await started.get(name);
    const r = res[key];
    assert.ok(!res.void && !res.error && r && !r.error, `${name}: the run broke — ${res.error ?? r?.error ?? 'no result'}${res.root ? ` (root ${res.root})` : ''}`);
    return r;
  };
}
const arm = arms(runTurnMessagesArm, 'turnMessages', ['several', 'watchdog', 'receipt-timeout', 'crash', 'late', 'cli-turn', 'pause-human', 'pause-auto', 'single']);
const measured = arms(runInflightArm, 'inflight', ['image', 'permission', 'question', 'interrupt-keep', 'interrupt-takeback', 'restart-kill', 'restart-close', 'restart-interrupt-close']);

test('1. everything keyed on the message of the turn accepts a set', async () => {
  const r = await arm('several');
  assert.ok(r.before.turn && r.afterPeer.turn === r.before.turn && r.mid.turn === r.before.turn, 'the running turn keeps its identity while messages join it');
  assert.ok(r.mid.toolStillRunning && r.mid.queued === 0, 'both messages were handed to the CLI while the turn ran');
  assert.deepEqual(r.mid.pending, ['P1', 'P2', 'P3'], 'pending-prompt record: every message of the turn is owed');
  assert.deepEqual(r.afterRecovery.pendingIds, r.mid.pendingIds, 'the recovery pass reads every message of the turn as live: nothing re-sent');
  assert.equal(r.mid.receipt, null, 'delivery receipt: handed over is not read');
  assert.equal(r.receipts.P2.outcome, 'started');
  assert.equal(r.receipts.P3.outcome, 'started');
  assert.ok(r.mid.clock.startedAt < r.p2SentAt, 'control: before the read, the turn is older than the message');
  assert.ok(r.end.clock.startedAt >= r.p2SentAt && r.end.clock.endedAt >= r.end.clock.startedAt, 'turn clock: the loop reads "a turn took the order" after it was sent');
  assert.deepEqual([r.end.turn, r.end.gateHeld, r.end.turnEnds, r.end.pending], [null, false, 1, []], 'turn release: one result ends the three');
  assert.deepEqual(r.requests, [['P1'], ['P1', 'P2', 'P3']], 'the model read them in the same turn');

  const w = await arm('watchdog');
  assert.deepEqual([w.mid.queued, w.mid.receipt], [0, null], 'a silent turn with one unread message and an empty queue');
  assert.equal(w.releasedWhileNotSilent, false);
  assert.equal(w.released, true, 'stuck-turn watchdog: the unread message counts as waiting on the gate');
  assert.deepEqual([w.end.gateHeld, w.end.receipt?.outcome], [false, 'dropped']);

  const t = await arm('receipt-timeout');
  assert.deepEqual([t.atTimeout.receipt.outcome, t.atTimeout.toolStillRunning, t.atTimeout.pending], ['timeout', true, ['P1']], 'a receipt that times out takes its message back');
  assert.deepEqual([t.end.turnEnds, t.requests], [1, [['P1'], ['P1']]], 'and the model never reads it');

  const c = await arm('crash');
  assert.equal(c.mid.receipt, null);
  assert.equal(c.end.receipt.outcome, 'dropped', 'a CLI that dies with an unread message answers its receipt');
});

test('2. a result that names several messages settles all of them and only them; a turn the CLI started releases no other', async () => {
  const all = await arm('several');
  assert.deepEqual(all.end.pending, []);
  const late = await arm('late');
  assert.equal(late.atFirstEnd.gateHeld, true, 'the first result left the unread message its turn');
  assert.ok(late.atFirstEnd.turn && late.atFirstEnd.turn !== late.firstTurn, 'the held turn is now the unread message’s');
  assert.equal(late.atFirstEnd.receipt, null, 'its receipt was not settled by a result that does not name it');
  assert.deepEqual(late.between.pending, ['P2'], 'only the named message left the pending record');
  assert.deepEqual([late.end.turnEnds, late.end.turn, late.end.pending, late.receipts.P2.outcome], [2, null, [], 'started']);
  assert.deepEqual(late.requests, [['P1'], ['P1', 'P2']]);

  const cli = await arm('cli-turn');
  assert.deepEqual([cli.atCliTurnEnd.gateHeld, cli.atCliTurnEnd.turn], [true, cli.held.turn], 'the CLI’s own turn did not release it');
  assert.deepEqual(cli.between.pending, ['P2']);
  assert.deepEqual([cli.end.turnEnds, cli.end.turn, cli.end.pending], [3, null, []]);
});

test('3. a turn with any human message is a human turn for the Pause', async () => {
  const human = await arm('pause-human');
  assert.equal(human.before.human, true, 'a human message joined an automatic turn');
  assert.equal(human.interrupt, 'skipped', 'the real Pause trap leaves that turn running');
  assert.deepEqual(human.turnEndEvents.map((e) => e.stopReason === 'interrupted'), [false]);
  const auto = await arm('pause-auto');
  assert.equal(auto.before.human, false);
  assert.equal(auto.interrupt, 'interrupted', 'control: the same pause interrupts the automatic turn');
});

test('4. a turn with one message behaves as before', async () => {
  const r = await arm('single');
  assert.equal(r.mid.receipt?.outcome, 'started', 'the receipt settles at the hand-over');
  assert.deepEqual([r.mid.gateHeld, r.mid.human, r.mid.pending], [true, false, ['P1']]);
  assert.deepEqual([r.end.turn, r.end.gateHeld, r.end.turnEnds, r.end.pending], [null, false, 1, []]);
  assert.ok(r.end.clock.startedAt >= r.sentAt && r.end.clock.startedAt < r.receipts.P1.at + 1000 && r.end.clock.endedAt >= r.end.clock.startedAt);
});

test('5. the unmeasured cases, measured with the real CLI (the facts written into #1211)', async () => {
  const image = await measured('image');
  assert.deepEqual(image.facts.results.map((x) => x.named), [['P1', 'IMG']], 'an image sent during a turn is read in it');
  assert.equal(image.requests.at(-1).hasImage, true);
  for (const name of ['permission', 'question']) {
    const r = await measured(name);
    assert.deepEqual([r.abortedWhileParked, r.requestsWhileParked, r.resultsWhileParked], [false, 1, 0], `${name}: the parked request is left alone`);
    assert.deepEqual(r.facts.results.map((x) => x.named), [['P1', 'P2']], `${name}: read after the answer, same turn`);
  }
  const keep = await measured('interrupt-keep');
  assert.deepEqual(keep.receipt.still_queued, ['P2']);
  assert.deepEqual(keep.facts.results.map((x) => x.named), [['P1'], ['P2']], 'the interrupted CLI starts a turn for what waits');
  const back = await measured('interrupt-takeback');
  assert.equal(back.takenBack, true);
  assert.deepEqual([back.facts.results.length, back.requests.some((q) => q.carries.includes('P2'))], [1, false]);
  const killed = await measured('restart-kill');
  assert.ok(killed.facts.before.transcript.every((l) => !l.tags.includes('P2') || l.type === 'queue-operation'), 'killed: only the enqueue line');
  assert.equal(killed.facts.after.requests.some((q) => q.carries.includes('P2')), false, 'killed: the unread message is lost to the CLI');
  const closed = await measured('restart-close');
  assert.deepEqual(closed.facts.before.results.map((x) => x.named), [['P1', 'P2']], 'stdin end: the CLI reads it before leaving');
  const cut = await measured('restart-interrupt-close');
  assert.equal(cut.facts.before.requests.some((q) => q.carries.includes('P2')), true, 'interrupt then close: it opens a turn that is cut');
  assert.equal(cut.facts.before.results.some((x) => x.named.includes('P2')), false);
});
