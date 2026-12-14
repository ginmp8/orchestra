// #899 criterion 4 — the must-FAIL mutant: with the argv-secret check REMOVED the refusal clause (settings-secret-refusal.test.ts) goes red.
// Each mutant is a COPY of src/shared + the CLI front under $TMPDIR (the tree is never touched); the unmutated copy must pass first (an instrument that cannot go green proves nothing).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLAUSE = 'src/cli/settings-secret-refusal.test.ts';

function copyTree(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-mutant-'));
  fs.cpSync(path.join(ROOT, 'src', 'shared'), path.join(dir, 'src', 'shared'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src', 'cli'), { recursive: true });
  for (const f of ['settings-cmd.ts', 'settings-secret-refusal.test.ts']) fs.copyFileSync(path.join(ROOT, 'src', 'cli', f), path.join(dir, 'src', 'cli', f));
  return dir;
}
const clause = (dir: string) => spawnSync(process.execPath, ['--test', '--experimental-strip-types', '--no-warnings', path.join(dir, CLAUSE)], { encoding: 'utf8', timeout: 120_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined } }); // NODE_TEST_CONTEXT would make the child print no TAP
function mutate(dir: string, file: string, from: string, to: string): void {
  const p = path.join(dir, file);
  const src = fs.readFileSync(p, 'utf8');
  assert.equal(src.split(from).length - 1, 1, `mutant anchor is in ${file} exactly once: ${from.slice(0, 50)}`);
  fs.writeFileSync(p, src.replace(from, to));
}

const MUTANTS: Array<[string, string, string, string]> = [
  ['refuseArgvSecret never refuses', 'src/shared/cli-secret-args.ts', 'if (!secretArg) return null;', 'return null;'],
  ['a positional secret value is accepted', 'src/shared/cli-secret-args.ts', 'if (positionalsOf(argv).length > wanted) return', 'if (false) return'],
  ['a secret entry without --stdin is accepted', 'src/shared/cli-secret-args.ts', "if (!argv.includes('--stdin')) return", 'if (false) return'],
  ['the front ignores the refusal and sends the argv secret', 'src/cli/settings-cmd.ts', 'if (why) return refuse(EXIT_USAGE, why);\n    const v = secretFromStdin(deps.readStdin());\n    if (v === null) return refuse(EXIT_USAGE, `${where}', 'const v = secretFromStdin(deps.readStdin());\n    if (v === null) return refuse(EXIT_USAGE, `${where}'],
];

test('4. the unmutated copy passes the refusal clause (the instrument can go green)', () => {
  const dir = copyTree();
  try {
    const r = clause(dir);
    assert.equal(r.status, 0, r.stdout.slice(-2000) + r.stderr.slice(-1000));
    assert.match(r.stdout, /^# pass 5$/m, 'the clause ran its 5 tests (not zero)');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

for (const [name, file, from, to] of MUTANTS) {
  test(`4. must-FAIL mutant: ${name} → the refusal clause fails`, () => {
    const dir = copyTree();
    try {
      mutate(dir, file, from, to);
      const r = clause(dir);
      assert.match(r.stdout, /^# (tests|pass) \d+$/m, 'the clause actually ran');
      assert.notEqual(r.status, 0, `the mutant "${name}" SURVIVED the refusal clause`);
      assert.match(r.stdout, /^not ok/m, 'it failed by an assertion, not by a crash on load');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
}
