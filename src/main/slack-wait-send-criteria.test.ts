// #1139 criteria tests (one per numbered criterion): each drives the real flow (turn end / `canUseTool` / gate → wait store → host → Slack process →
// fake Slack → session; only `query` and the judge's `claude` faked, the daemon's clock moved) in scripts/slack-wait-send.real-host.rig.ts, run here in a child under scripts/.r2-register.mjs;
// each test below asserts ITS subtest passed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RIG = 'scripts/slack-wait-send.real-host.rig.ts';

let whole: { status: number | null; stdout: string; stderr: string } | undefined;
const passed = (n: number): void => {
  whole ??= spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', '--test', '--test-force-exit', RIG], {
    cwd: ROOT, encoding: 'utf8', timeout: 300_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined, ORCHESTRA_SESSION_KEY: '', ORCHESTRA_WS_ID: '', ORCHESTRA_SOCK: '' }, // a child `--test` under a runner would inherit NODE_TEST_CONTEXT and print no TAP
  });
  assert.match(whole.stdout, new RegExp(`^ok \\d+ - ${n}\\. `, 'm'), `subtest "${n}." did not pass (rig exit ${whole.status})\n${whole.stdout.slice(-6000)}\n${whole.stderr.slice(-2500)}`);
};

test('1. a wait that opens while its workspace is seen posts nothing; leaving it unanswered posts it; answering first posts nothing', () => passed(1));
test('2. with a delay, an answer within it means no message; the delay runs from the opening, or from leaving the workspace', () => passed(2));
test('3. during quiet hours nothing is posted; at their end each wait still open gets one message in its own thread, and there is no recap', () => passed(3));
test('4. quiet hours that cross midnight, and a computer that slept through their end, are handled', () => passed(4));
test('5. formal questions, permissions, gates and error stops follow the same rule', () => passed(5));
test('6. a question of a listening agent follows the rule; an agent started from Slack still asks in its thread at once', () => passed(6));
test('7. the messages are on by default; the delay and the quiet hours are settings in the app and the CLI', () => passed(7));
test('8. must fail: a message for a workspace the human is looking at, two messages for one wait, a message at 03:00', () => passed(8));
// Beside the criteria: what the review found.
test('a settled thread of any kind takes no bare approval, is marked when ended in Orchestra, and a gate shows its whole question', () => passed(9));
test('a workspace left while a refused post waits counts the delay from then', () => passed(10));
