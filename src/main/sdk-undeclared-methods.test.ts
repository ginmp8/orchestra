// Orchestra calls Query methods the SDK's typings do not declare; each call degrades silently when one is gone, so an SDK bump
// that drops one must fail here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { query } from '@anthropic-ai/claude-agent-sdk';

test('the installed SDK still has every undeclared Query method agent-sdk.ts calls', () => {
  // A child that never answers: nothing is spawned.
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), killed: false, exitCode: 0, kill: () => true,
  });
  const q = query({
    prompt: (async function* () {})(),
    options: { pathToClaudeCodeExecutable: '/bin/true', spawnClaudeCodeProcess: () => child as never },
  });
  const have = q as unknown as Record<string, unknown>;
  const missing = ['getSettings', 'enableRemoteControl', 'mcpAuthenticate', 'request'].filter((m) => typeof have[m] !== 'function');
  q.close();
  assert.deepEqual(missing, []);
});
