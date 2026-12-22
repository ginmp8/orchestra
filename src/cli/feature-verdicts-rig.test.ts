// #1049 — the ticket's criteria, each driven through the REAL flow by ONE run of scripts/feature-verdicts-flow.mjs (built CLI → real `/call` and `/watch` routes →
// real feature store → `orchestra feature report`, past days run under a shifted clock). One test per criterion.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '../..');
interface Clause { clause: string; ok: boolean; [k: string]: unknown }
let clauses: Clause[] = [];
let output = '';
const green = (name: string) => {
  const c = clauses.find((x) => x.clause === name);
  assert.ok(c, `rig clause ${name} missing — rig output: ${output.slice(-1200)}`);
  assert.equal(c.ok, true, `${name}: ${JSON.stringify(c).slice(0, 2000)}`);
};

before(() => {
  assert.ok(fs.existsSync(path.join(root, 'dist-electron/cli.js')), 'dist-electron/cli.js missing — run `pnpm run build:cli` (the pretest hook does)');
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', 'scripts/feature-verdicts-flow.mjs'], {
    cwd: root, encoding: 'utf8', timeout: 400_000,
    env: { ...process.env, ORCHESTRA_HOME: '', ORCHESTRA_SOCK: '' }, // the flow builds its own scratch home and socket
  });
  output = `${r.stdout}\n${r.stderr}`;
  const last = r.stdout.trim().split('\n').filter((l) => l.startsWith('{')).pop() ?? '{}';
  clauses = (JSON.parse(last) as { clauses?: Clause[] }).clauses ?? [];
});

test('1. no emploi over 90 days of real counting gives remove-candidate; over 89 days too-early', () => green('clock'));
test('2. 3 refused or failed out of 10 gives improve; 2 of 10 and 3 of 9 do not', () => green('failures'));
test('3. a median from 0.8 s to 1.7 s gives improve; from 0.2 s to 0.6 s does not', () => green('median'));
test('4. a command that waits by design never gets improve for its duration', () => green('waits'));
test('5. a filet de sécurité that never fired gives safety-net, never remove-candidate', () => green('safety_net'));
test('6. a gap inside the 90 days gives too-early, never remove-candidate', () => green('gap'));
test('7. a feature added later has its own 90 days', () => green('added_later'));
test('8. rebuilt data never shortens the 90 days', () => green('rebuilt'));
test('9. a mécanisme with more than 20 % of at least 10 firings without effect gives improve; pending and unknown left out', () => green('mechanisms'));
