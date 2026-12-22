// #1045 — the ticket's criteria, each driven through the REAL flow by ONE run of scripts/feature-report-flow.mjs (built CLI → real `/call` route → real feature store →
// `orchestra feature report --json`; real no-agent runner; generated hook scripts). One test per criterion; criterion 6 is src/shared/feature-catalogue.test.ts.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '../..');
interface Clause { clause: string; ok: boolean; [k: string]: unknown }
let clauses: Clause[] = [];
let output = '';
const green = (...names: string[]) => {
  for (const name of names) {
    const c = clauses.find((x) => x.clause === name);
    assert.ok(c, `rig clause ${name} missing — rig output: ${output.slice(-1200)}`);
    assert.equal(c.ok, true, `${name}: ${JSON.stringify(c).slice(0, 2000)}`);
  }
};

before(() => {
  assert.ok(fs.existsSync(path.join(root, 'dist-electron/cli.js')), 'dist-electron/cli.js missing — run `pnpm run build:cli` (the pretest hook does)');
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', 'scripts/feature-report-flow.mjs'], {
    cwd: root, encoding: 'utf8', timeout: 400_000,
    env: { ...process.env, ORCHESTRA_HOME: '', ORCHESTRA_SOCK: '' }, // the flow builds its own scratch home and socket
  });
  output = `${r.stdout}\n${r.stderr}`;
  const last = r.stdout.trim().split('\n').filter((l) => l.startsWith('{')).pop() ?? '{}';
  clauses = (JSON.parse(last) as { clauses?: Clause[] }).clauses ?? [];
});

test('1. one CLI command is exactly one emploi in `feature report --json`, through /call or without the host', () => green('one_call', 'one_settings', 'one_offline', 'watch_spellings'));
test('2. the source is agent from an agent workspace, human from a plain shell, host when the Boucle runs it', () => green('source_human', 'source_agent', 'source_host'));
test('3. a command issued by a generated hook script is not counted', () => green('hook'));
test('4. a refused command and a failed command are counted as such', () => green('refused', 'refused_parse', 'refused_thrown', 'refused_wait', 'broken_route', 'failed_handler', 'failed_hostdown'));
test('5. a feature never used is listed with 0, and the report says since when each feature is counted', () => green('never_used'));
test('7. no argument, error text, path, branch or workspace id is in the store; a mutant that stores one is caught', () => green('privacy', 'privacy_mutant'));
test('8. a store that cannot be written leaves the output and exit code unchanged, and the report shows the gap', () => green('unwritable_dir', 'unwritable_readonly'));
test('9. rows older than 1 year are dropped', () => green('retention'));
