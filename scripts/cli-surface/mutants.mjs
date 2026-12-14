// #903 — the 4 must-FAIL mutants of the composed CLI-surface rig (spec #890). Each NEUTERS one exported function by NAME (TypeScript AST, no anchor text to go stale):
// the clause it guards must turn the rig red. Frozen names: refuseSelfApproval (#897), refuseArgvSecret (#899), recordAliasCall (#902); the journal write is #904's (JOURNAL_WRITE_FN, reconciled at CONNECT).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

export const JOURNAL_WRITE_FN = 'recordCall';
/** `clause` = the rig clause that must read red; `body` = what the function becomes (the guard removed). */
export const MUTANTS = [
  { id: 'self-approval', clause: 'self-approval', file: 'src/main/cli-self-approval.ts', fn: 'refuseSelfApproval', body: 'return null;' },
  { id: 'argv-secret', clause: 'argv-secret', file: 'src/shared/cli-secret-args.ts', fn: 'refuseArgvSecret', body: 'return null;' },
  { id: 'journal', clause: 'journal', file: 'src/main/cli-call-journal.ts', fn: JOURNAL_WRITE_FN, body: 'return;' },
  { id: 'alias-counter', clause: 'alias-counter', file: 'src/main/cli-alias-host.ts', fn: 'recordAliasCall', body: 'return;' },
];
/** The clauses the rig prints a `CLAUSE <id> PASS|FAIL` line for — every mutant kills exactly its own. */
export const CLAUSES = ['agent-send-wait', 'permission-answer', 'self-approval', 'argv-secret', 'stdin-secret', 'journal', 'alias-counter'];

/** `text` with the body of top-level function `fn` replaced by `body`. Throws unless exactly one such declaration (a stale name is REFUSED, never a silent no-op). */
export function neuter(text, fn, body, file = 'x.ts') {
  const ts = createRequire(import.meta.url)('typescript');
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const hits = [];
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name?.text === fn && st.body) hits.push(st.body);
    if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) {
      if (ts.isIdentifier(d.name) && d.name.text === fn && d.initializer && (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer)) && ts.isBlock(d.initializer.body)) hits.push(d.initializer.body);
    }
  }
  if (hits.length !== 1) throw new Error(`${file}: REFUSED as stale — ${hits.length} block-bodied declaration(s) of ${fn} (need exactly 1)`);
  return `${text.slice(0, hits[0].getStart(sf))}{ ${body} }${text.slice(hits[0].getEnd())}`;
}

/** Apply a mutant under `root`; returns { file, original } so the caller restores it byte-exact. */
export function applyMutant(root, m) {
  const file = path.join(root, m.file);
  const original = fs.readFileSync(file);
  fs.writeFileSync(file, neuter(original.toString('utf8'), m.fn, m.body, m.file));
  return { file, original };
}
export function restoreMutant({ file, original }) {
  fs.writeFileSync(file, original);
  if (!fs.readFileSync(file).equals(original)) throw new Error(`${file}: restore is not byte-exact`);
}
