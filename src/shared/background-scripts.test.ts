import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanOutputTail, lastOutputLine, parseScriptLaunch, reconcileTasks, runningScripts, scriptLabel, scriptTitle, shortDuration, stripScripts } from './background-scripts.ts';
import { emptySession, foldEvent, normalizeSdkMessage } from './agent-events.ts';
import type { BackgroundTask } from './types.ts';

const task = (id: string, o: Partial<BackgroundTask> = {}): BackgroundTask => ({ id, description: id, status: 'running', startedAt: 1000, ...o });
const fold = (msgs: object[]) => {
  const ctx = { seq: 0, now: () => 5000 };
  return msgs.flatMap((m) => normalizeSdkMessage({ type: 'system', ...m } as never, ctx)).reduce(foldEvent, emptySession('w')).tasks;
};
const live = (...tasks: object[]) => ({ subtype: 'background_tasks_changed', tasks });

test('a window that never saw the start shows the script from the reattach snapshot', () => {
  const tasks = fold([live({ task_id: 'b1', task_type: 'local_bash', description: 'Watch tickets' })]);
  assert.deepEqual(runningScripts(tasks).map((t) => [t.id, t.description, t.startedAt]), [['b1', 'Watch tickets', 5000]]);
});

test('the snapshot never resurrects a finished script', () => {
  const tasks = fold([
    { subtype: 'task_started', task_id: 'b1', description: 'x', task_type: 'local_bash' },
    { subtype: 'task_notification', task_id: 'b1', status: 'completed' },
    live({ task_id: 'b1', task_type: 'local_bash', description: 'x' }),
  ]);
  assert.equal(tasks.b1.status, 'completed');
});

test('a foreground Bash is no script until it moves to the background', () => {
  const started = { subtype: 'task_started', task_id: 'b1', description: 'build', task_type: 'local_bash', is_backgrounded: false };
  assert.equal(runningScripts(fold([started])).length, 0);
  assert.equal(runningScripts(fold([started, { subtype: 'task_updated', task_id: 'b1', patch: { is_backgrounded: true } }])).length, 1);
  assert.equal(runningScripts(fold([started, live({ task_id: 'b1', task_type: 'local_bash' })])).length, 1);
});

test('the strip takes a foreground command once it has held the turn for 10 s, a background one at once', () => {
  const tasks = { f: task('f', { foreground: true }), b: task('b'), a: task('a', { foreground: true, taskType: 'local_agent' }) };
  assert.deepEqual(stripScripts(tasks, 10_999).map((t) => t.id), ['b']);
  assert.deepEqual(stripScripts(tasks, 11_000).map((t) => t.id), ['f', 'b']);
  assert.deepEqual(stripScripts(undefined, 11_000), []);
});

test('subagents and settled tasks are no scripts', () => {
  const list = [task('a', { taskType: 'local_agent' }), task('b', { subagentType: 'Explore' }), task('c', { status: 'stopped' }), task('d', { taskType: 'local_bash' })];
  assert.deepEqual(runningScripts(Object.fromEntries(list.map((t) => [t.id, t]))).map((t) => t.id), ['d']);
  assert.deepEqual(runningScripts(undefined), []);
});

test('reconcile: adds a host script, takes its details and its earlier start', () => {
  assert.deepEqual(Object.keys(reconcileTasks({}, [task('b1')], 9000)), ['b1']);
  const out = reconcileTasks({ b1: task('b1', { startedAt: 8000 }) }, [task('b1', { description: '', startedAt: 2000, outputTail: 'ok' })], 9000);
  assert.deepEqual([out.b1.startedAt, out.b1.outputTail, out.b1.description], [2000, 'ok', 'b1']);
});

test('reconcile: a script the host lost goes away and can come back; one born after the question stays', () => {
  const gone = reconcileTasks({ b1: task('b1') }, [], 9000);
  assert.deepEqual(gone, {});
  assert.equal(reconcileTasks(gone, [task('b1')], 9999).b1.status, 'running');
  const young = { b1: task('b1', { startedAt: 9500 }) };
  assert.equal(reconcileTasks(young, [], 9000), young);
});

test('reconcile: a finished card is untouched, a missed end is taken, nothing new = same reference', () => {
  const mine = { b1: task('b1', { status: 'completed' }), b2: task('b2') };
  assert.equal(reconcileTasks(mine, [task('b1'), task('b2')], 9000), mine);
  assert.equal(reconcileTasks(mine, [task('b2', { status: 'failed' })], 9000).b2.status, 'failed');
  assert.deepEqual(reconcileTasks({}, [task('b3', { status: 'completed' })], 9000), {});
});

const rec = (o: object) => JSON.stringify(o);
const use = (id: string, input: object) => rec({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input }] } });
const result = (id: string, toolUseResult: object) => rec({ type: 'user', timestamp: '2026-12-22T13:21:53.209Z', message: { content: [{ type: 'tool_result', tool_use_id: id }] }, toolUseResult });

test('parseScriptLaunch finds the command, the start and the output file', () => {
  const text = [use('t0', { command: 'ls' }), use('t1', { command: './watch.sh', description: 'Watch' }), result('t1', { backgroundTaskId: 'b1', backgroundOutputPath: '/x/tasks/b1.output' })].join('\n');
  assert.deepEqual(parseScriptLaunch(text, 'b1'), { startedAt: Date.parse('2026-12-22T13:21:53.209Z'), outputPath: '/x/tasks/b1.output', command: './watch.sh', description: 'Watch' });
  assert.equal(parseScriptLaunch(text, 'b2'), null);
  assert.equal(parseScriptLaunch('{"backgroundTaskId":"b1" broken', 'b1'), null);
});

test('parseScriptLaunch reads a Monitor and survives a launch outside the text', () => {
  assert.equal(parseScriptLaunch([use('m1', { command: 'tail -f x' }), result('m1', { taskId: 'b9' })].join('\n'), 'b9')?.command, 'tail -f x');
  assert.equal(parseScriptLaunch(result('m1', { taskId: 'b9' }), 'b9')?.command, undefined);
});

test('output and labels', () => {
  assert.equal(cleanOutputTail('\x1b[32mok\x1b[0m\r\n10%\r50%\r100%\n\n'), 'ok\n100%');
  assert.equal(cleanOutputTail('a\nb\nc\n', 2), 'b\nc');
  assert.equal(lastOutputLine('a\n b \n'), 'b');
  assert.equal(lastOutputLine(undefined), '');
  assert.equal(scriptTitle({ description: '', command: ' sleep 5\necho x' }), 'sleep 5 echo x');
  assert.equal(scriptTitle({ description: '' }), 'Script sans nom');
  assert.deepEqual([45e3, 52 * 60e3, 125 * 60e3, -5].map(shortDuration), ['45 s', '52 min', '2 h 05', '0 s']);
});

test('a command the agent did not describe is never the name: a sentence, and the command on one line', () => {
  const command = `cd /home/me/repo; python3 - <<'EOF'\nprint(1)\nEOF\n${'node test.mjs; '.repeat(20)}`;
  const flat = command.trim().replace(/\s+/g, ' ').replace('cd /home/me/repo; ', '');
  assert.deepEqual(scriptLabel({ description: command, command, foreground: true }), { title: 'L’agent attend la fin d’une commande', command: flat });
  assert.deepEqual(scriptLabel({ description: command }), { title: 'Script sans nom', command: flat });
  assert.deepEqual(scriptLabel({ description: 'Run the tests', command }), { title: 'Run the tests' });
  assert.deepEqual(scriptLabel({ description: 'cd /x && pnpm test', command: 'cd /x && pnpm test' }), { title: 'pnpm test' });
});
