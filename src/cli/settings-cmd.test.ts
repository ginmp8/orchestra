// #899 criteria tests 1, 2, 3, 5 — they need the REAL host handlers (store.ts imports directory modules only scripts/.r2-register.mjs resolves), so they live in
// settings-cmd.real-host.rig.ts and run here in a child under that loader. Each test below asserts ITS subtest passed (a missing / failing one reads as red).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const child = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', '--test', 'src/cli/settings-cmd.real-host.rig.ts'], {
  cwd: ROOT, encoding: 'utf8', timeout: 240_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined, ORCHESTRA_SESSION_KEY: '', ORCHESTRA_WS_ID: '' }, // a child `--test` under a runner would inherit NODE_TEST_CONTEXT and print no TAP
});
const passed = (prefix: string): boolean => new RegExp(`^ok \\d+ - ${prefix}`, 'm').test(child.stdout);

for (const [n, what] of [
  ['1.', 'settings list shows each key with type and current value; set with a wrong type is refused naming the type'],
  ['2.', 'settings set changes what the window\'s Settings dialog reads'],
  ['3.', 'a secret in argv is refused naming --stdin; via stdin it is stored, never printed, the journal line carries no value'],
  ['5.', 'account verbs cover every account host method'],
] as const) {
  test(`${n} ${what}`, () => {
    assert.equal(child.status, 0, `real-host rig exit ${child.status}\n${child.stdout.slice(-3000)}\n${child.stderr.slice(-1500)}`);
    assert.ok(passed(n.replace('.', '\\.')), `subtest "${n}" passed in the real-host run`);
  });
}
