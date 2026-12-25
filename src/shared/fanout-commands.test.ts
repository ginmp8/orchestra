// #1156 — the tracker over a session's events: every way a command can end gives it a closed record. Invented commands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCommandTracker, memberOf, type CommandEvent, type CommandRun } from './fanout-commands.ts';
import { ticketCommands } from './fanout-audit-commands.ts';

const use = (id: string, command: string, extra: Record<string, unknown> = {}): CommandEvent => ({ type: 'tool-use', toolUseId: id, name: 'Bash', input: { command, ...extra } });
const result = (id: string, extra: Partial<CommandEvent> = {}): CommandEvent => ({ type: 'tool-result', toolUseId: id, content: 'ok', isError: false, ...extra });
const brief = (r: CommandRun): unknown => [r.id, r.cls, r.exit, r.ms];

test('ok, failed, interrupted and rejected', () => {
  const t = createCommandTracker();
  t.onEvent(use('a', 'pnpm test'), 0);
  assert.deepEqual(t.onEvent(result('a'), 1000).map(brief), [['a', 'tests', 'ok', 1000]]);
  t.onEvent(use('b', 'sleep 9'), 0);
  assert.deepEqual(t.onEvent(result('b', { isError: true, content: 'Exit code 1' }), 5).map(brief), [['b', 'wait', 'failed', 5]]);
  t.onEvent(use('c', 'ls'), 0);
  assert.deepEqual(t.onEvent(result('c', { isError: true, nonExecutionKind: 'interrupted' }), 7).map(brief), [['c', 'other', 'interrupted', 7]]);
  t.onEvent(use('d', 'ls'), 0);
  assert.deepEqual(t.onEvent(result('d', { isError: true, nonExecutionKind: 'user-rejected' }), 7), [], 'a call that never ran is not timed');
});

test('a cut turn or an ended session closes what is open; a clean turn end does not', () => {
  const t = createCommandTracker();
  t.onEvent(use('a', 'pnpm test'), 0);
  assert.deepEqual(t.onEvent({ type: 'turn-end', isError: false, stopReason: 'end_turn' }, 10), []);
  assert.deepEqual(t.onEvent({ type: 'turn-end', isError: true, stopReason: 'error' }, 20).map(brief), [['a', 'tests', 'interrupted', 20]]);
  t.onEvent(use('b', 'pnpm test'), 30);
  assert.deepEqual(t.close(9_000_000, false).map(brief), [['b', 'tests', 'unfinished', null]]);
  assert.deepEqual(t.close(9_000_000, false), []);
});

test('a background command: recorded at launch with no duration, then at its end under the same id', () => {
  for (const input of [{ run_in_background: true }, {}]) {
    const t = createCommandTracker();
    t.onEvent(use('a', 'pnpm test', input), 0);
    t.onEvent({ type: 'task', kind: 'started', taskId: 'k1', toolUseId: 'a' }, 1);
    const content = [{ type: 'text', text: input.run_in_background ? 'Command running in background with ID: k1.' : 'Command was manually backgrounded by user with ID: k1' }];
    assert.deepEqual(t.onEvent(result('a', { content }), 2).map(brief), [['a', 'tests', 'background', null]]);
    assert.deepEqual(t.onEvent({ type: 'task', kind: 'updated', taskId: 'k1', status: 'failed' }, 500).map(brief), [['a', 'tests', 'failed', 500]]);
    assert.deepEqual(t.onEvent({ type: 'task', kind: 'notification', taskId: 'k1', status: 'failed' }, 900), [], 'ended once');
  }
});

test('commands of one batch run one after the other; two sub-agents\' commands overlap and keep their whole duration', () => {
  for (const [second, ms] of [['m1', 400], ['m2', 1399]] as const) {
    const t = createCommandTracker();
    t.onEvent({ ...use('a', 'pnpm test'), batch: 'm1' }, 0);
    t.onEvent({ ...use('b', 'npx tsc --noEmit'), batch: second }, 1);
    t.onEvent(result('a'), 1000);
    assert.deepEqual(t.onEvent(result('b'), 1400).map(brief), [['b', 'typecheck', 'ok', ms]]);
  }
});

test('the CLI\'s own wordings: a timed-out command that had printed is in the background, a call stopped while running is interrupted', () => {
  const t = createCommandTracker();
  t.onEvent(use('a', 'pnpm test'), 0);
  const content = '# pass 41\n# fail 5\nCommand did not complete within its 600s timeout and was moved to the background (ID: k1). Output is being written to: x';
  assert.deepEqual(t.onEvent(result('a', { content }), 600_000).map(brief), [['a', 'tests', 'background', null]]);
  assert.deepEqual(t.onEvent({ type: 'task', kind: 'notification', taskId: 'k1', toolUseId: 'a', status: 'failed' }, 900_000).map(brief), [['a', 'tests', 'failed', 900_000]]);
  t.onEvent(use('b', 'pnpm test'), 0);
  const stopped = 'The user doesn\'t want to proceed with this tool use. The tool use was rejected: this call was stopped while running, not refused before it ran.';
  assert.deepEqual(t.onEvent(result('b', { isError: true, content: stopped, nonExecutionKind: 'user-rejected' }), 500).map(brief), [['b', 'tests', 'interrupted', 500]]);
});

test('a ticket whose only command has no duration is not measured, never 0', () => {
  const t = ticketCommands([rec('a', 'implementer', 0, null, 'tests')], [{ stage: 'writing', from: new Date(0).toISOString(), to: new Date(60_000).toISOString() }]);
  assert.deepEqual([t.measured, t.checksMs, t.waitMs, t.stages, t.untimed], [false, null, null, [{ stage: 'writing', checksMs: null, waitMs: null }], { background: 1 }]);
});

test('a member is the ticket\'s implementer or its recorded reviewer, nobody else', () => {
  const state = { tickets: { 7: { implementer: 'w1', review: { reviewer: { id: 'w2' } } }, 8: { implementer: null, review: { reviewer: null } } } };
  assert.deepEqual(memberOf(state, 'w1'), { ticket: '7', role: 'implementer' });
  assert.deepEqual(memberOf(state, 'w2'), { ticket: '7', role: 'reviewer' });
  assert.equal(memberOf(state, 'w3'), null);
});

const rec = (id: string, role: 'implementer' | 'reviewer', at: number, ms: number | null, cls: 'tests' | 'wait' | 'other') =>
  ({ ticket: '7', role, ws: role, id, at: new Date(at).toISOString(), ms, cls, exit: ms === null ? 'background' as const : 'ok' as const });

test('per stage: overlaps counted once, a sleep over a background test is a check, and a stage with no record of its member is not measured', () => {
  const m = 60_000;
  const span = (stage: 'writing' | 'review' | 'corrections', from: number, to: number) => ({ stage, from: new Date(from).toISOString(), to: new Date(to).toISOString() });
  const t = ticketCommands(
    [rec('a', 'implementer', 0, 4 * m, 'tests'), rec('b', 'implementer', 2 * m, 4 * m, 'wait'), rec('c', 'implementer', 3 * m, 1 * m, 'tests'), rec('d', 'implementer', 20 * m, null, 'tests')],
    [span('writing', 0, 5 * m), span('review', 5 * m, 10 * m), span('corrections', 10 * m, 30 * m)],
  );
  assert.deepEqual(t.stages, [
    { stage: 'writing', checksMs: 4 * m, waitMs: 1 * m },
    { stage: 'review', checksMs: null, waitMs: null }, // the reviewer recorded nothing: never 0
    { stage: 'corrections', checksMs: 0, waitMs: 0 },
  ]);
  assert.deepEqual([t.checksMs, t.waitMs, t.untimed], [4 * m, 2 * m, { background: 1 }]);
});
