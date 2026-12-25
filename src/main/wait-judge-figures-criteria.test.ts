// #1137 criteria tests (6 and 7 here guard 2, 5 and the counts; criterion 6 itself is the built-app rig). They drive the real flow (composer handler → session queue → judge host → a judge process → stores → CLI) in
// wait-judge-figures.real-host.rig.ts, run here in a child under scripts/.r2-register.mjs; each test asserts ITS subtest passed.
// Criterion 6 (the built app, with screenshots) is scripts/e2e-wait-judge.sh (`pnpm run test:wait-judge`).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RIG = 'src/main/wait-judge-figures.real-host.rig.ts';

let whole: ReturnType<typeof spawnSync<string>> | undefined;
const passed = (n: number): void => {
  whole ??= spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', '--test', '--test-force-exit', RIG], {
    cwd: ROOT, encoding: 'utf8', timeout: 300_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined, ORCHESTRA_SESSION_KEY: '', ORCHESTRA_WS_ID: '', ORCHESTRA_SOCK: '' }, // a child `--test` under a runner would inherit NODE_TEST_CONTEXT and print no TAP
  });
  assert.match(whole.stdout, new RegExp(`^ok \\d+ - ${n}\\. `, 'm'), `subtest "${n}." did not pass (rig exit ${whole.status})\n${whole.stdout.slice(-4000)}\n${whole.stderr.slice(-1500)}`);
};

for (const [n, what] of [
  [1, 'the model is a setting of the app and the CLI, used at the next turn end; an unknown model is refused with a reason'],
  [2, '« il m’attendait » on a workspace with no wait opens one and counts one miss'],
  [3, 'the report gives, per period, turns judged, waits opened, unsure, misses, « rien à faire », failed calls and the model'],
  [4, 'the figures hold no message text and no line'],
  [5, 'must fail: a miss counted twice for one turn'],
  [6, 'a turn no model read counts one miss apart from the model’s, and a verdict under way is waited for'],
  [7, 'must fail: « rien à faire » on a wait the human opened counted as the judge’s wrong alert'],
] as const) {
  test(`${n}. ${what}`, () => passed(n));
}
