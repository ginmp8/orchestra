// #903 — the must-FAIL mutants of the closed CLI surface (spec #890). Each NEUTERS one exported function by NAME (TypeScript AST, no anchor text to go stale) in a COPY of the source tree
// (the driver never touches the working tree); the clause it guards in scripts/e2e-cli-grammar.mjs must turn red, alone. Names: refuseSelfApproval (#897), refuseArgvSecret (#899), recordAliasCall (#902), appendCallJournal (#904).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

/** `clause` = the rig clause that must read red; `body` = what the function becomes (the guard removed). */
export const MUTANTS = [
  { id: 'self-approval', clause: 'self_approval', file: 'src/main/cli-self-approval.ts', fn: 'refuseSelfApproval', body: 'return null;' },
  { id: 'argv-secret', clause: 'argv_secret', file: 'src/shared/cli-secret-args.ts', fn: 'refuseArgvSecret', body: 'return null;' },
  { id: 'journal', clause: 'journal', file: 'src/main/call-journal.ts', fn: 'appendCallJournal', body: 'return;' },
  { id: 'alias-counter', clause: 'alias_counter', file: 'src/main/cli-alias-host.ts', fn: 'recordAliasCall', body: 'return;' },
];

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

/** A scratch copy of `root`'s source tree (src + package.json + tsconfig, node_modules linked) — the mutant is written into the copy only. Returns its path. */
export function copyTree(root, into) {
  const tree = path.join(into, 'tree');
  fs.mkdirSync(tree, { recursive: true });
  fs.cpSync(path.join(root, 'src'), path.join(tree, 'src'), { recursive: true });
  for (const f of ['package.json', 'tsconfig.json']) if (fs.existsSync(path.join(root, f))) fs.copyFileSync(path.join(root, f), path.join(tree, f));
  if (fs.existsSync(path.join(root, 'node_modules'))) fs.symlinkSync(path.join(root, 'node_modules'), path.join(tree, 'node_modules'));
  return tree;
}
/** Write mutant `m` into `tree` (a copy). */
export function applyMutant(tree, m) {
  const file = path.join(tree, m.file);
  if (!fs.existsSync(file)) throw new Error(`${m.file}: REFUSED as stale — the file is absent from the tree (its ticket is not connected)`);
  fs.writeFileSync(file, neuter(fs.readFileSync(file, 'utf8'), m.fn, m.body, m.file));
}
