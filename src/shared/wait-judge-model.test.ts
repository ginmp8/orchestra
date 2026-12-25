import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_JUDGE_MODEL, JUDGE_MODEL_IDS, isKnownJudgeModel, judgeModelOf, unknownJudgeModel } from './wait-judge-model.ts';

test('the default is Haiku 5.5 and is a listed model', () => {
  assert.equal(DEFAULT_JUDGE_MODEL, 'claude-haiku-5-5');
  assert.ok(isKnownJudgeModel(DEFAULT_JUDGE_MODEL));
  assert.equal(judgeModelOf(undefined), DEFAULT_JUDGE_MODEL);
});

test('a listed id or alias is kept; anything else falls to the default and is refused with the list', () => {
  for (const id of ['claude-sonnet-5-6', 'opus']) assert.equal(judgeModelOf(id), id);
  for (const bad of ['', 'gpt-9', 'claude-haiku-9', 7, null]) assert.equal(judgeModelOf(bad), DEFAULT_JUDGE_MODEL);
  assert.match(unknownJudgeModel('gpt-9'), /unknown model "gpt-9"/);
  for (const id of JUDGE_MODEL_IDS) assert.ok(unknownJudgeModel('x').includes(id));
});
