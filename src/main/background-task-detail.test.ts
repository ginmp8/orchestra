import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MISS_RETRY_MS, withScriptDetails } from './background-task-detail.ts';
import type { BackgroundTask } from '../shared/types.ts';

const world = (output: string, outName = 'b1.output') => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bgdetail-'));
  fs.mkdirSync(path.join(dir, 'tasks'));
  const out = path.join(dir, 'tasks', outName);
  fs.writeFileSync(out, output);
  const lines = [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: './watch.sh', description: 'Watch' } }] } },
    { type: 'user', timestamp: '2026-12-22T13:21:53.000Z', message: { content: [{ type: 'tool_result', tool_use_id: 't1' }] }, toolUseResult: { backgroundTaskId: 'b1', backgroundOutputPath: out } },
  ];
  return { transcript: path.join(dir, 's.jsonl'), text: lines.map((l) => JSON.stringify(l)).join('\n') + '\n' };
};
const task: BackgroundTask = { id: 'b1', description: '', status: 'running', startedAt: Date.parse('2026-12-22T14:10:13Z') };

test('a reattached script gets its name, command, real start and last output back', async () => {
  const w = world('x'.repeat(20_000) + '\n15:10 ok open=9\n');
  fs.writeFileSync(w.transcript, w.text);
  const [t] = await withScriptDetails([task], w.transcript);
  assert.deepEqual([t.description, t.command, t.startedAt, t.outputTail], ['Watch', './watch.sh', Date.parse('2026-12-22T13:21:53Z'), '15:10 ok open=9']);
  assert.ok(t.lastOutputAt);
});

test('a silent script has no output; a file that is not the task’s own is never read', async () => {
  for (const w of [world(''), world('secret', 'other.output')]) {
    fs.writeFileSync(w.transcript, w.text);
    const [t] = await withScriptDetails([task], w.transcript);
    assert.equal(t.command, './watch.sh');
    assert.equal(t.outputTail, undefined);
  }
});

test('no transcript yet: the task stands as it is, and the launch is found on a later read', async () => {
  const w = world('ok');
  assert.deepEqual(await withScriptDetails([task], w.transcript, 0), [task]);
  fs.writeFileSync(w.transcript, w.text);
  assert.equal((await withScriptDetails([task], w.transcript, MISS_RETRY_MS))[0].command, './watch.sh');
  assert.deepEqual(await withScriptDetails([task], null), [task]);
});
