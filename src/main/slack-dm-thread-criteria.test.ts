// #1080 criteria tests. 1–6 drive the real flow (fake Slack → Slack process → host routes → session queue → CLI) in
// slack-dm-thread.real-host.rig.ts, run here in a child under scripts/.r2-register.mjs; each test asserts ITS subtest passed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RIG = 'src/main/slack-dm-thread.real-host.rig.ts';
const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8');
const node = (args: string[]): { status: number | null; stdout: string; stderr: string } =>
  spawnSync(process.execPath, args, {
    cwd: ROOT, encoding: 'utf8', timeout: 300_000,
    env: { ...process.env, NODE_TEST_CONTEXT: undefined, ORCHESTRA_SESSION_KEY: '', ORCHESTRA_WS_ID: '', ORCHESTRA_SOCK: '' }, // NODE_TEST_CONTEXT: the child would print no TAP
  });

let whole: ReturnType<typeof node> | undefined;
const passed = (n: number): void => {
  whole ??= node(['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', '--test', '--test-force-exit', RIG]);
  assert.match(whole.stdout, new RegExp(`^ok \\d+ - ${n}\\. `, 'm'), `subtest "${n}." did not pass (rig exit ${whole.status})\n${whole.stdout.slice(-4000)}\n${whole.stderr.slice(-1500)}`);
};

for (const [n, what] of [
  [1, 'a direct message outside a thread starts a new workspace; its reply, questions and reactions land in that message\'s thread'],
  [2, 'a reply in that thread continues the same workspace, unarchives it, and gives only the messages since the bot\'s last reply'],
  [3, 'reading, posting and editing from the agent work on that thread'],
  [4, 'on upgrade the former single link of the conversation is dropped, its workspace untouched; an owed demande gets its reply'],
  [5, 'only the conversation between the owner and the bot starts or continues work; any other direct message starts nothing'],
  [6, 'must-fail: a reply in one thread reaches no other workspace; another conversation starts no workspace'],
] as const) {
  test(`${n}. ${what}`, () => passed(n));
}

// The arms themselves are proven red by 5 and 6; the mutants that break them run on GitHub (nightly), here only their anchors.
test('7. tested through the real Slack process, the fake Slack and the real host routes, with a mutant per must-fail arm', () => {
  passed(5);
  passed(6);
  const r = node(['scripts/slack-bot-mutants.mjs', '--check-anchors']);
  assert.equal(r.status, 0, `${r.stdout.slice(-2000)}\n${r.stderr.slice(-2000)}`);
  for (const id of ['M58-dm-one-link', 'M59-any-dm-is-a-demande', 'M60-former-dm-link-kept', 'M61-owed-demande-lost'])
    assert.ok(read('scripts/slack-bot-mutants.mjs').includes(id), id);
});

test('8. the codebase map describes it, and the fixtures use only invented Slack ids', () => {
  const map = read('docs/codebase-map/slack-bot.md');
  for (const said of ['#1080', 'conversations.list', 'botDmChannel', 'slack-dm-thread.real-host.rig.ts']) assert.ok(map.includes(said), said);
  const ids = new Set(read(RIG).match(/\b[CDTUW]0[A-Z0-9]{3,}\b/g));
  assert.deepEqual([...ids].sort(), ['D0COLLEAG1', 'D0ELSEWHERE', 'D0OWNERDM1', 'T0TEAM', 'U0ALICE01', 'U0OWNER01']);
});
