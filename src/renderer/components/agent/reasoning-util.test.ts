import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reasoningLine, reasoningTitle } from './reasoning-util.ts';

test('reasoningLine flattens markdown marks and line breaks, and keeps snake_case names', () => {
  assert.equal(reasoningLine('Checking `last_step` and **why**.\n\nNext, the *fold*.\n\n'), 'Checking last_step and why. Next, the fold.');
});

test('reasoningTitle rounds to seconds, switches to minutes, and never invents a duration', () => {
  assert.equal(reasoningTitle(5200), 'Thought 5s');
  assert.equal(reasoningTitle(200), 'Thought 1s');
  assert.equal(reasoningTitle(59_700), 'Thought 1m 00s');
  assert.equal(reasoningTitle(125_000), 'Thought 2m 05s');
  assert.equal(reasoningTitle(undefined), 'Thought');
});
