// #1156 criteria tests on the host: the real session path (only the CLI replaced) → commands.jsonl → `fanout audit`, in member-commands.real-host.rig.ts, run here in a child under scripts/.r2-register.mjs; each test
// asserts ITS subtest passed. 2 is shared/fanout-command-class.test.ts; 5, 6 and 8 (never 0) are cli/fanout-audit-commands.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RIG = 'src/main/member-commands.real-host.rig.ts';

let whole: ReturnType<typeof spawnSync<string>> | undefined;
const passed = (name: string): void => {
  whole ??= spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', '--test', '--test-force-exit', RIG], {
    cwd: ROOT, encoding: 'utf8', timeout: 120_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined, ORCHESTRA_SESSION_KEY: '', ORCHESTRA_WS_ID: '', ORCHESTRA_SOCK: '' }, // a child `--test` under a runner would inherit NODE_TEST_CONTEXT and print no TAP
  });
  assert.match(whole.stdout, new RegExp(`^ok \\d+ - ${name}\\. `, 'm'), `subtest "${name}." did not pass (rig exit ${whole.status})\n${whole.stdout.slice(-4000)}\n${whole.stderr.slice(-1500)}`);
};

test('1. start, duration and class of the shell commands of each loop member, implementers and reviewers', () => { passed('1'); passed('1b'); });
test('3 / 8. the command text is not stored: class, duration and exit state only', () => passed('3 / 8'));
test('4. a failed, interrupted or background command never stays open', () => passed('4'));
test('7. recording holds no command back, and a failed write fails none', () => passed('7'));
