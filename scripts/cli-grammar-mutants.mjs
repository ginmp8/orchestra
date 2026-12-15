// #904 — must-FAIL arms of the generated-grammar rig (scripts/e2e-cli-grammar.mjs): each mutant breaks ONE host rule in a COPY of the source tree (never the working tree) and the rig run over
// that copy (CLI_GRAMMAR_TREE) must turn the NAMED clause red; the unmutated copy must be green first (a rig that is red on a clean tree proves nothing).
// Usage: node scripts/cli-grammar-mutants.mjs [--only 1,2]   → one JSON line, RC 0 = every mutant killed on its clause
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const R = 'src/main/call-route-host.ts';
// [name, file, find (exactly once), replacement, the clause that must go red]
export const MUTANTS = [
  ['journal write skipped (a write leaves no line)', R, 'if (entry.writes) {', 'if (entry.writes && false) {', 'journal'],
  ['a read is journaled', R, 'if (entry.writes) {', 'if (true) {', 'journal'],
  ['a target-required verb runs without a target', R, "if (typeof target !== 'string' || !target.trim()) return {", "if (false) return {", 'target'],
  ['the host trusts a session key it cannot vouch for', R, "if (verdict !== 'ok') return finish(", "if (false) return finish(", 'journal'],
  // #901 — the fleet nouns
  ['`run resume` is a read (its write is not journaled)', 'src/shared/cli-registry-fleet.ts', "writeOn('run', 'resume',", "readOn('run', 'resume',", 'run_pause_resume'],
  ['the CLI pauses hard whatever mode was asked', 'src/main/pause-ui-host.ts', "{ wsId: String(wsId ?? ''), mode });", "{ wsId: String(wsId ?? ''), mode: 'hard' });", 'run_pause_resume'],
  ['`gate resolve` drops the ruling text', 'src/main/human-gates.ts', 'resolveHumanGate(Number(gateId), String(resolution ?? \'\'));', "resolveHumanGate(Number(gateId), '');", 'gate_resolve'],
  ['a method outside the registry is called', R, 'if (!entry) return { ok: false,', 'if (false) return { ok: false,', 'target'],
];

const only = process.argv.includes('--only') ? new Set(process.argv[process.argv.indexOf('--only') + 1].split(',').map(Number)) : null;
const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'cli-grammar-mut-'));
const tree = path.join(tmp, 'tree');
fs.mkdirSync(tree);
fs.cpSync(path.join(root, 'src'), path.join(tree, 'src'), { recursive: true });
for (const f of ['package.json', 'tsconfig.json']) fs.copyFileSync(path.join(root, f), path.join(tree, f));
fs.symlinkSync(path.join(root, 'node_modules'), path.join(tree, 'node_modules'));

const rig = () => spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', 'scripts/e2e-cli-grammar.mjs'], {
  cwd: root, encoding: 'utf8', timeout: 300_000, env: { ...process.env, CLI_GRAMMAR_TREE: tree },
});
const verdict = (r) => { try { return JSON.parse(r.stdout.trim().split('\n').filter((l) => l.startsWith('{')).pop()); } catch { return null; } };
const out = { baseline: null, mutants: [] };
try {
  const base = verdict(rig());
  out.baseline = base?.ok === true;
  if (!out.baseline) throw new Error(`ABORT: the unmutated copy is not green: ${JSON.stringify(base)?.slice(0, 400)}`);
  for (const [i, [name, f, find, repl, clauseName]] of MUTANTS.entries()) {
    if (only && !only.has(i + 1)) continue;
    const p = path.join(tree, f);
    const src = fs.readFileSync(p, 'utf8');
    const n = src.split(find).length - 1;
    if (n !== 1) throw new Error(`ABORT: mutant ${i + 1} "${name}": target occurs ${n}× in ${f} (want exactly 1)`);
    fs.writeFileSync(p, src.replace(find, () => repl));
    const v = verdict(rig());
    fs.writeFileSync(p, src);
    const red = v?.clauses?.find((c) => c.clause === clauseName);
    out.mutants.push({ n: i + 1, name, clause: clauseName, killed: !!v && v.ok === false && red?.ok === false });
  }
} catch (e) {
  out.error = String(e?.message ?? e);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
const ok = !out.error && out.baseline && out.mutants.every((m) => m.killed);
console.log(JSON.stringify({ ok, ...out }));
process.exit(ok ? 0 : 1);
