// #904 — the ticket's criteria 1–5, 7 and 8, each driven through the REAL flow: the BUILT CLI (dist-electron/cli.js) → a unix socket serving the real `/call` route (call-route-host.ts)
// → the real apiHandlers / store / journal, i.e. scripts/e2e-cli-grammar.mjs (the composed rig later tickets extend). One rig run, one test per criterion asserting ITS clauses.
// Criterion 6 (completeness) is src/shared/cli-registry.test.ts. The rig needs `pnpm run build:cli` (the `pretest` hook); a missing bundle FAILS here, it never skips.
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '../..');
interface Clause { clause: string; ok: boolean; [k: string]: unknown }
let clauses: Clause[] = [];
let rigOutput = '';
const clause = (name: string): Clause => {
  const c = clauses.find((x) => x.clause === name);
  assert.ok(c, `rig clause ${name} missing — rig output: ${rigOutput.slice(-600)}`);
  return c;
};
const green = (...names: string[]) => { for (const n of names) assert.equal(clause(n).ok, true, `${n}: ${JSON.stringify(clause(n))}`); };

before(() => {
  assert.ok(fs.existsSync(path.join(root, 'dist-electron/cli.js')), 'dist-electron/cli.js missing — run `pnpm run build:cli` (the pretest hook does)');
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', 'scripts/e2e-cli-grammar.mjs'], { cwd: root, encoding: 'utf8', timeout: 300_000 });
  rigOutput = `${r.stdout}\n${r.stderr}`;
  const last = r.stdout.trim().split('\n').filter((l) => l.startsWith('{')).pop() ?? ''; // the JSON line; CLAUSE / HOST-ROLE lines (#903) follow it
  clauses = (JSON.parse(last) as { clauses: Clause[] }).clauses;
});

test('1. orchestra --help lists the nouns; orchestra workspace --help lists each verb with its args, types and help line — generated from the registry', () => {
  green('help');
});

test('2. every workspace verb changes the host state the window would show (create, archive/unarchive, rename, reorder, reparent, seen/unread, inbox)', () => {
  green('create', 'archive', 'rename', 'reorder', 'reparent', 'seen_unread', 'inbox');
});

test('3. --json prints one JSON value on every command; a failure exits non-zero with the reason on stderr', () => {
  green('json');
});

test('4. a session-acting command without its target is refused; a target is an id, a branch name or a handle, resolved by the host', () => {
  green('target');
  assert.deepEqual([clause('archive').byId, clause('archive').byBranch, clause('archive').byHandle], [true, true, true]);
});

test('5. every write leaves one journal line (time, host-resolved caller, method, target, ok/refused + reason), reads none; log calls filters by --ws / --since', () => {
  green('journal', 'journal_filters', 'zero_tokens');
});

test('7. must-FAIL mutant: with the journal write skipped the rig\'s journal clause fails (and the other host-rule mutants die on their clause)', () => {
  const r = spawnSync(process.execPath, ['scripts/cli-grammar-mutants.mjs'], { cwd: root, encoding: 'utf8', timeout: 900_000 });
  const verdict = JSON.parse(r.stdout.trim().split('\n').pop() ?? '{}') as { ok: boolean; baseline: boolean; mutants: Array<{ n: number; name: string; clause: string; killed: boolean }>; error?: string };
  assert.equal(verdict.baseline, true, verdict.error ?? 'the unmutated copy must be green');
  const journalSkipped = verdict.mutants.find((m) => /journal write skipped/.test(m.name));
  assert.ok(journalSkipped && journalSkipped.clause === 'journal' && journalSkipped.killed, JSON.stringify(verdict));
  assert.deepEqual(verdict.mutants.filter((m) => !m.killed), [], 'every mutant is killed on its clause');
});

test('8. the rig is classified in .github/ci-rigs.json with its paths; ADR 0016 is committed', () => {
  const file = JSON.parse(fs.readFileSync(path.join(root, '.github/ci-rigs.json'), 'utf8')) as { rigs: Array<{ id: string; class: string; paths?: string[] }> };
  const rig = file.rigs.find((r) => r.id === 'test:cli-grammar');
  assert.ok(rig && rig.class === 'RUNS_IN_CI' && rig.paths?.includes('scripts/e2e-cli-grammar.mjs') && rig.paths.includes('src/main/call-route-host.ts') && rig.paths.includes('@bundle:cli'), JSON.stringify(rig)?.slice(0, 300));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  assert.match(pkg.scripts['test:cli-grammar'] ?? '', /e2e-cli-grammar\.mjs/);
  const adr = fs.readdirSync(path.join(root, 'docs/adr')).find((f) => f.startsWith('0016-'));
  assert.ok(adr, 'docs/adr/0016-*.md');
  const text = fs.readFileSync(path.join(root, 'docs/adr', adr), 'utf8');
  assert.match(text, /human's authority/i);
  assert.match(text, /OWN session/);
  assert.match(text, /argv/i);
});
