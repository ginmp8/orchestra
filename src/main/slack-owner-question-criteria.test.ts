// #1081 criteria tests (one per numbered criterion). 1–7 drive the real flow (CLI → hooks socket → host → Slack process → fake Slack → session, `canUseTool`)
// in slack-owner-question.real-host.rig.ts, run here in a child under scripts/.r2-register.mjs; each test below asserts ITS subtests passed.
// 8 checks the ticket's must-fail arms (their subtests green, their mutants registered with live anchors); 9 reads the map and the fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RIG = 'src/main/slack-owner-question.real-host.rig.ts';
const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8');

const runRig = (root: string, ...extra: string[]): { status: number | null; stdout: string; stderr: string } =>
  spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', '--test', '--test-force-exit', ...extra, RIG], {
    cwd: root, encoding: 'utf8', timeout: 300_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined, ORCHESTRA_SESSION_KEY: '', ORCHESTRA_WS_ID: '', ORCHESTRA_SOCK: '' }, // a child `--test` under a runner would inherit NODE_TEST_CONTEXT and print no TAP
  });

let whole: ReturnType<typeof runRig> | undefined;
const passed = (n: string): void => {
  whole ??= runRig(ROOT);
  assert.match(whole.stdout, new RegExp(`^ok \\d+ - ${n}\\. `, 'm'), `subtest "${n}." did not pass (rig exit ${whole.status})\n${whole.stdout.slice(-4000)}\n${whole.stderr.slice(-1500)}`);
};

for (const [n, subtests, what] of [
  [1, ['1', '1b'], "a listening workspace's question opens a thread in the direct messages with the bot, with its name and the options"],
  [2, ['2'], "the owner's answer in that thread reaches the agent and closes the question; an answer in Orchestra marks the Slack one"],
  [3, ['3'], 'two agents asking at the same time get two threads and each gets its own answer'],
  [4, ['4'], "a later message in a question's thread goes to the workspace that asked"],
  [5, ['5'], 'a workspace with a fil lié asks there only; with the messages off, one without asks in Orchestra only'],
  [6, ['6', '6b'], 'the question is never posted where a colleague can read it, outside a fil lié'],
  [7, ['7'], "must-fail: an answer reaching another agent, two answers both accepted, a colleague's message taken as the answer"],
] as const) {
  test(`${n}. ${what}`, () => subtests.forEach((s) => passed(s)));
}

// The arms: each is proven by its own subtest (6 = posted where a colleague reads; 7 = another agent, two answers, a colleague), and is a mutant
// of scripts/slack-bot-mutants.mjs (run by GitHub, never here) whose anchors this test checks.
test('8. through the real Slack process, the fake Slack and the real host routes, each must-fail arm of the ticket turns a test red', () => {
  passed('6');
  passed('7');
  const rig = read('scripts/slack-bot-mutants.mjs');
  for (const id of ['M62-question-any-thread', 'M63-question-answered-twice', 'M64-question-colleague-answers', 'M65-question-in-channel']) assert.ok(rig.includes(`'${id}'`), `${id} is a mutant of the rig`);
  const anchors = spawnSync(process.execPath, ['scripts/slack-bot-mutants.mjs', '--check-anchors'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(anchors.status, 0, anchors.stdout + anchors.stderr);
});

test("9. the codebase map describes the owner's question threads, and the fixtures use only invented Slack ids", () => {
  const map = read('docs/codebase-map/slack-bot.md');
  for (const word of ['post-owner-thread', 'openOwnerThread', 'questionKeysOfWorkspace', 'slack-owner-question-criteria.test.ts']) assert.ok(map.includes(word), `the map names ${word}`);
  const invented = /^(U0(OWNER01|ALICE01)|C0CHANNEL1|D0OWNER01|T0TEAM)$/;
  for (const file of [RIG]) {
    for (const [id] of read(file).matchAll(/\b[UCTGDW]0[A-Z0-9]{2,}\b/g)) assert.match(id, invented, `${file}: ${id} is not one of the invented fixture ids`);
  }
});
