// #1140 criteria tests (one per numbered criterion): each drives the real flow (turn end → judge → wait store → host → Slack process → fake
// Slack → session queue) in the #1140 subtests of slack-wait.real-host.rig.ts, run here in ONE child under scripts/.r2-register.mjs.
// All names, ids and messages are invented (public repo).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RIG = 'src/main/slack-wait.real-host.rig.ts';

let whole: ReturnType<typeof spawnSync<string>> | undefined;
const passed = (n: number): void => {
  whole ??= spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', '--test', '--test-force-exit', '--test-name-pattern=^(2[1-9]|30)\\. ', RIG], {
    cwd: ROOT, encoding: 'utf8', timeout: 400_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined, ORCHESTRA_SESSION_KEY: '', ORCHESTRA_WS_ID: '', ORCHESTRA_SOCK: '' }, // a child `--test` under a runner would inherit NODE_TEST_CONTEXT and print no TAP
  });
  assert.match(whole.stdout, new RegExp(`^ok \\d+ - ${n}\\. (?!.*# SKIP)`, 'm'), `subtest "${n}." did not pass (rig exit ${whole.status})\n${whole.stdout.slice(-4000)}\n${whole.stderr.slice(-1500)}`);
};

for (const [n, subtests, what] of [
  [1, [21], 'after an answer in the thread, the agent’s reply and its next wait are posted there'],
  [2, [22], 'after an answer in Orchestra, the next wait opens a new thread'],
  [3, [23, 28, 29, 30], 'a bare answer outside a thread while a sent wait is open starts no workspace: numbered choices, « nouvelle demande » among them; anything else starts'],
  [4, [24], 'the picked wait receives the original message; « nouvelle demande » starts the workspace with it'],
  [5, [25], 'with no sent wait open, a message outside a thread starts a workspace as today'],
  [6, [26], 'an unreadable choice gets a hint; the held message survives a restart'],
  [7, [27], 'must-fail: a stray « ok » reaching an agent without a choice; a held message both delivered and started'],
] as const) {
  test(`${n}. ${what}`, () => subtests.forEach(passed));
}
