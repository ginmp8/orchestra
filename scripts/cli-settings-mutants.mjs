// #899 — mutation proof of `orchestra settings|account`: each mutant breaks ONE rule and the NAMED arm of scripts/e2e-cli-settings.mjs (built CLI, over a REBUILT cli.js) must go RED.
// The argv-secret mutants are also killed by the unit tests (settings-secret-mutant.test.ts runs them in a copy); this script proves the same through the built CLI + host + journal.
// Anchors are verified exactly-once; every file is restored byte-exact after each mutant, and cli.js is rebuilt clean at the end.   Usage: node scripts/cli-settings-mutants.mjs [--only 1,3] [--list]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SA = 'src/shared/cli-secret-args.ts';
const CMD = 'src/cli/settings-cmd.ts';
const KEYS = 'src/shared/cli-settings-keys.ts';
// [name, file, find, replace, the rig arm that must fail]
const MUTANTS = [
  ['the argv-secret check removed (refuseArgvSecret never refuses)', SA, 'if (!secretArg) return null;', 'return null;', 'secret_argv'],
  ['a positional secret value is accepted when --stdin is also given', SA, 'if (positionalsOf(argv).length > wanted) return', 'if (false) return', 'secret_argv'],
  ['the front sends the argv secret to the host (refusal ignored)', CMD, 'if (why) return refuse(EXIT_USAGE, why);\n    const v = secretFromStdin(deps.readStdin());\n    if (v === null) return refuse(EXIT_USAGE, `${where}', 'const v = secretFromStdin(deps.readStdin());\n    if (v === null) return refuse(EXIT_USAGE, `${where}', 'secret_argv'],
  ['`settings set <secret-key> <value>` skips the argv check', CMD, "if (why) return refuse(EXIT_USAGE, why);\n    const v = secretFromStdin(deps.readStdin());\n    if (v === null) return refuse(EXIT_USAGE, `settings set", "const v = secretFromStdin(deps.readStdin());\n    if (v === null) return refuse(EXIT_USAGE, `settings set", 'secret_argv'],
  ['a stored secret is printed back', CMD, "return ok(json ? JSON.stringify({ ok: true }) : entry.secret ? 'stored' : 'regenerated');", "return ok(entry.secret ? `stored ${secret}` : 'regenerated');", 'secret_stdin'],
  ['`get` of a secret key prints its value', KEYS, "if (k.getMethod === 'getLinearKeySource') return raw === 'env'", "if (k.getMethod === 'getLinearKeySource') return String(raw) === 'env' && false ? '' : raw === 'stored' ? 'lin_api_RIGSECRET0123456789abcdef' : raw === 'env'", 'secret_get_hidden'],
  ['a wrong bool is accepted as false', KEYS, "if (v === 'false' || v === 'off') return { ok: true, value: false };\n      return bad();", "return { ok: true, value: v === 'true' || v === 'on' };", 'wrong_type'],
  ['an int is not checked', KEYS, "if (k.type === 'int' ? !/^-?\\d+$/.test(t) : !/^-?(\\d+\\.?\\d*|\\.\\d+)$/.test(t)) return bad();", '', 'wrong_type'],
  ['an enum value outside the choices is accepted', KEYS, 'return k.choices?.includes(v) ? { ok: true, value: v } : bad();', 'return { ok: true, value: v };', 'wrong_type'],
  ['set patches the wrong field (the dialog keeps reading the old value)', KEYS, "case 'patch': return [{ [k.field as string]: value }];", "case 'patch': return [{ [`${k.field as string}_`]: value }];", 'set_dialog_reads'],
  ['a vague delay set drops the other delay (merge form not merged)', KEYS, "case 'merge': return [{ ...((current && typeof current === 'object' ? current : {}) as Record<string, unknown>), [k.field as string]: value }];", "case 'merge': return [{ [k.field as string]: value }];", 'set_dialog_reads'],
];

if (process.argv.includes('--list')) { for (const [n, f, , , a] of MUTANTS) console.log(`${f}\t${a}\t${n}`); process.exit(0); }
const only = process.argv.includes('--only') ? new Set(process.argv[process.argv.indexOf('--only') + 1].split(',').map(Number)) : null;
let survived = 0; let aborted = null;
const files = new Map();
const restoreAll = () => { for (const [f, b] of files) fs.writeFileSync(f, b); };
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restoreAll(); process.exit(130); });
const build = () => spawnSync('pnpm', ['run', 'build:cli'], { cwd: root, encoding: 'utf8' });
const rig = () => spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', 'scripts/e2e-cli-settings.mjs'], { cwd: root, encoding: 'utf8', timeout: 300_000 });
const verdictOf = (r) => { try { return JSON.parse(r.stdout.slice(r.stdout.indexOf('{'))); } catch { return null; } };
try {
  for (const [, f] of MUTANTS) { const p = path.join(root, f); if (!files.has(p)) files.set(p, fs.readFileSync(p)); }
  if (build().status !== 0) throw new Error('ABORT: build:cli failed on the unmutated tree');
  const base = rig();
  if (base.status !== 0) throw new Error(`ABORT: the unmutated rig is not green: ${base.stdout.slice(-400)}`);
  console.log(`baseline green (${verdictOf(base)?.arms} arms)`);
  for (const [i, [name, f, find, repl, arm]] of MUTANTS.entries()) {
    if (only && !only.has(i + 1)) continue;
    const p = path.join(root, f); const src = files.get(p).toString('utf8');
    const n = src.split(find).length - 1;
    if (n !== 1) throw new Error(`ABORT: mutant ${i + 1} "${name}": target occurs ${n}× in ${f} (want 1)`);
    fs.writeFileSync(p, src.replace(find, () => repl));
    let how = 'no bundle';
    let killed = true;
    if (build().status === 0) { const r = rig(); const v = verdictOf(r); killed = r.status !== 0 && !!v && Array.isArray(v.bad) && v.bad.includes(arm); how = v ? `bad: ${(v.bad ?? []).join(',')}` : 'rig crashed'; if (r.status !== 0 && !killed) how += ` — NOT the expected arm ${arm}`; }
    restoreAll();
    if (!killed) survived++;
    console.log(`  ${killed ? 'KILLED  ' : 'SURVIVED'} ${String(i + 1).padStart(2)} ${name} (${how})`);
  }
} catch (e) { aborted = e.message; } finally { restoreAll(); if (build().status !== 0) console.log('WARNING: final clean rebuild of cli.js failed'); }
if (aborted) { console.log(aborted); process.exit(2); }
console.log(`\n${MUTANTS.length - survived}/${MUTANTS.length} killed; ${survived} survived`);
process.exit(survived === 0 ? 0 : 1);
