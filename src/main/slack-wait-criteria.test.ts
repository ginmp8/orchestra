// #1138 criteria tests (one per numbered criterion): each drives the real flow (wait store → host → Slack process → fake Slack → session queue;
// switches through the real CLI) in slack-wait.real-host.rig.ts, run here in ONE child under scripts/.r2-register.mjs; each test asserts ITS
// subtests passed. All names, ids and messages are invented (public repo).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RIG = 'src/main/slack-wait.real-host.rig.ts';

let whole: ReturnType<typeof spawnSync<string>> | undefined;
const passed = (n: string): void => {
  whole ??= spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', '--test', '--test-force-exit', RIG], {
    cwd: ROOT, encoding: 'utf8', timeout: 400_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined, ORCHESTRA_SESSION_KEY: '', ORCHESTRA_WS_ID: '', ORCHESTRA_SOCK: '' }, // a child `--test` under a runner would inherit NODE_TEST_CONTEXT and print no TAP
  });
  assert.match(whole.stdout, new RegExp(`^ok \\d+ - ${n}\\. `, 'm'), `subtest "${n}." did not pass (rig exit ${whole.status})\n${whole.stdout.slice(-4000)}\n${whole.stderr.slice(-1500)}`);
};

for (const [n, subtests, what] of [
  [1, ['2', '31'], 'with the messages on, a sure wait posts one message with its five parts; an unsure one posts nothing'],
  [2, ['3'], 'the owner’s reply in the thread reaches that agent as the human’s answer, ends the wait and starts no workspace'],
  [3, ['4'], 'a wait answered or settled in Orchestra marks its message « Répondu dans Orchestra »'],
  [4, ['5', '12'], 'in a settled thread a bare approval is not passed on and gets a note; any other text reaches the agent'],
  [5, ['6'], 'an agent started from Slack gets no second message'],
  [6, ['7'], 'a post Slack refuses is tried again like a question’s; the wait stays listed'],
  [7, ['9', '10'], 'after a Slack-process or daemon restart a thread still belongs to its agent and no wait is posted twice'],
  [8, ['1', '8'], 'switched off, nothing is posted; the global and per-repo switches work from the CLI and the app’s host methods; a repo switched off never posts'],
  [9, ['3', '5', '8', '11', '12'], 'must-fail: a reply reaching another agent, a colleague taken as the answer, a late « ok » approving something else, a post from a repo switched off'],
] as const) {
  test(`${n}. ${what}`, () => subtests.forEach((s) => passed(s)));
}
