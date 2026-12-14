// #903 (CLI 9/10, spec #890) — the composed CLI-surface rig (scripts/e2e-cli-surface.mjs, #904) under BOTH host roles + every must-FAIL mutant.
// Usage: node scripts/e2e-cli-surface-roles.mjs [--roles app,hostd] [--mutants self-approval,argv-secret,journal,alias-counter|none] [--build "<cmd>"]
// Verdict: every role PASSes clean (its `HOST-ROLE rig=cli-surface … verdict=PASS` line, not merely exit 0 — a VOID is no PASS) AND every mutant, under every role, exits non-zero with ITS clause red.
// Exit 0 only then; 1 = a role red / a mutant survived; 2 = usage; 3 = VOID (a role could not start).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRoleLine, parseHostRole } from './lib/host-role.mjs';
import { MUTANTS, applyMutant, restoreMutant } from './cli-surface/mutants.mjs';

export const RIG = 'cli-surface';
const REPO = process.env.CLI_SURFACE_ROOT ? path.resolve(process.env.CLI_SURFACE_ROOT) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n, d) => { const i = process.argv.indexOf(n); return i < 0 ? d : process.argv[i + 1]; };

/** One rig run under `role`: { code, out, role line, red clauses }. */
export function runRig(role, { root = REPO, env = {} } = {}) {
  const r = spawnSync('node', ['scripts/e2e-cli-surface.mjs'], { cwd: root, env: { ...process.env, HOST_ROLE: role, ...env }, encoding: 'utf8', maxBuffer: 64 << 20 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const lines = out.split('\n');
  return {
    code: r.status ?? 1, out,
    roleLine: lines.map(parseRoleLine).find((l) => l && l.rig === RIG && l.role === role) ?? null,
    red: lines.map((l) => /^CLAUSE (\S+) FAIL/.exec(l)?.[1]).filter(Boolean),
  };
}
/** Judge a clean run: PASS line AND exit 0. */
export const cleanVerdict = (r) => (r.code === 0 && r.roleLine?.verdict === 'PASS' ? 'PASS' : r.code === 3 || r.roleLine?.verdict === 'VOID' ? 'VOID' : 'FAIL');
/** Judge a mutant run: KILLED only when the rig is red (non-zero, not VOID) AND exactly the mutant's own clause is red (a host that crashed reddens every clause: that proves nothing about the guard). */
export const mutantVerdict = (m, r) => (r.code === 3 || r.roleLine?.verdict === 'VOID' ? 'VOID' : r.code !== 0 && r.red.length === 1 && r.red[0] === m.clause ? 'KILLED' : 'SURVIVED');

function main() {
  const roles = arg('--roles', 'app,hostd').split(',').map((r) => parseHostRole(r));
  const mArg = arg('--mutants', MUTANTS.map((m) => m.id).join(','));
  const picked = mArg === 'none' ? [] : mArg.split(',').map((id) => MUTANTS.find((m) => m.id === id) ?? (console.error(`usage: unknown mutant ${id}`), process.exit(2)));
  const build = arg('--build', 'pnpm run build:bundles');
  let bad = 0; let voided = 0;
  for (const role of roles) {
    const v = cleanVerdict(runRig(role));
    console.log(`[clean] role=${role} ${v}`);
    if (v === 'VOID') voided++; else if (v !== 'PASS') bad++;
  }
  for (const m of picked) for (const role of roles) {
    const applied = applyMutant(REPO, m);
    const restore = () => { restoreMutant(applied); return spawnSync('sh', ['-c', build], { cwd: REPO, stdio: 'inherit' }).status === 0; }; // the bundle is rebuilt from the restored source
    const onSig = () => { restore(); process.exit(130); };
    process.once('SIGINT', onSig); process.once('SIGTERM', onSig);
    let v;
    try {
      const b = spawnSync('sh', ['-c', build], { cwd: REPO, stdio: 'inherit' });
      v = b.status === 0 ? mutantVerdict(m, runRig(role)) : 'VOID';
    } finally {
      process.off('SIGINT', onSig); process.off('SIGTERM', onSig);
      if (!restore()) { console.error(`[mutant ${m.id}] the rebuild after the restore FAILED — dist holds a mutated bundle`); process.exit(1); }
    }
    console.log(`[mutant ${m.id}] role=${role} ${v}`);
    if (v === 'VOID') voided++; else if (v !== 'KILLED') bad++;
  }
  console.log(bad ? `cli-surface-roles: RED (${bad})` : voided ? `cli-surface-roles: VOID (${voided})` : 'cli-surface-roles: CLEAN');
  process.exit(bad ? 1 : voided ? 3 : 0);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) main();
