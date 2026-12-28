// #1136 criteria tests. 1–6, 8–13 drive the real flow in scripts/human-wait-kinds.rig.ts (session queue + canUseTool bridge, CLI, gate watcher,
// phone route; only the SDK's query is fake), run here in a child under scripts/.r2-register.mjs. 7 reads the sources.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let whole: { status: number | null; stdout: string; stderr: string } | undefined;
const passed = (n: number): void => {
  whole ??= spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', '--test', '--test-force-exit', 'scripts/human-wait-kinds.rig.ts'], {
    cwd: ROOT, encoding: 'utf8', timeout: 300_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined, ORCHESTRA_SESSION_KEY: '', ORCHESTRA_WS_ID: '', ORCHESTRA_SOCK: '' }, // a child `--test` under a runner would inherit NODE_TEST_CONTEXT and print no TAP
  });
  assert.match(whole.stdout, new RegExp(`^ok \\d+ - ${n}\\. `, 'm'), `subtest "${n}." did not pass (rig exit ${whole.status})\n${whole.stdout.slice(-4000)}\n${whole.stderr.slice(-1500)}`);
};

for (const [n, what] of [
  [1, 'a formal question and a permission request open a row, for a spawned agent too, with no model call'],
  [2, 'a gate addressed to the human has a row on the asking workspace, where it is answered as today'],
  [3, 'a turn stopped on an error or its turn limit opens a row with no model call; a resuming usage limit opens none'],
  [4, 'rows of every kind are in one list, oldest first; a question answered anywhere removes its row'],
  [5, 'opening a workspace clears its unread bell and leaves its wait, on the desktop and on the phone'],
  [6, 'a workspace with a wait shows the En attente glyph in its usual row'],
  [8, 'a workspace asking a formal question never has a second row for the words of the same turn'],
  [9, 'must fail: reading a workspace removes its row; a row left after its question was answered'],
  [10, '« rien à faire » on an open question does not bring its row back; an archived workspace waits for nothing'],
  [11, 'an MCP question survives a daemon restart and leaves no stale record'],
  [12, 'an answer sent from the phone ends the wait in words and tells its subscribers (#1141)'],
  [13, 'a call approved by itself clears the « waiting » its notification left, unless a question is open'],
] as const) {
  test(`${n}. ${what}`, () => passed(n));
}

const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8');
const sourceFiles = (dir: string): string[] =>
  fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const file = `${dir}/${e.name}`;
    return e.isDirectory() ? sourceFiles(file) : /\.(tsx?|css)$/.test(e.name) && !/\.test\./.test(e.name) ? [file] : [];
  });

test('7. the « Asks » section is gone, with no code left unused', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'src/renderer/components/AsksSection.tsx')), false);
  const dead = /AsksSection|asks-section|asks-glyph|asks-count|\bask-card|openHumanGateCount|syncWorkspaceGateCounts/;
  assert.deepEqual(sourceFiles('src').filter((f) => dead.test(read(f))), []);
});
