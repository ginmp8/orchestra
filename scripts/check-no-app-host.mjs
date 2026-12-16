#!/usr/bin/env node
// #462 gate: the app role hosts nothing. No host `start*` call is reachable from it: the STATIC import closure of src/main/index.ts (the app's entry; the daemon's module `src/main/hostd.ts`
// is loaded by a dynamic `import()` only for ORCHESTRA_ROLE=hostd) must not contain host-services.ts / hostd.ts, nor mention one of their entry points, nor take the host lock as the app.
//   node scripts/check-no-app-host.mjs [--root <repo>] [--list]   → CLEAN (RC 0) | DIRTY (RC 1)
//   node scripts/check-no-app-host.mjs --self-test                → positive + negative controls
// Positive control: the SAME scan on the daemon's entry (src/main/hostd.ts) must reach host-services.ts and find its start calls — else the scan is blind.
// Negative control (--self-test): a throwaway copy of src/main with a host start injected into index.ts must read DIRTY.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ENTRY = 'src/main/index.ts';
const DAEMON_ENTRY = 'src/main/hostd.ts';
const HOST_MODULES = ['src/main/host-services.ts', 'src/main/hostd.ts'];
/** The entry points of the host start list, read from the source (a new `start*` added to host-services.ts is covered with no edit here). */
function hostEntryPoints(root) {
  // `bootHostd` / `shutdownHostd` are index.ts's own calls through the dynamic module — guarded separately (dynamicEntryGuarded)
  const names = new Set(['runHostd']);
  const src = fs.readFileSync(path.join(root, 'src/main/host-services.ts'), 'utf8');
  for (const m of src.matchAll(/^export (?:async )?function (\w+)/gm)) names.add(m[1]);
  return [...names];
}

const IMPORT_RE = /(?:^|\n)[ \t]*(import|export)\s+(type\s+)?([^'";]*?)\s*from\s*['"]([^'"]+)['"]|(?:^|\n)[ \t]*import\s+['"]([^'"]+)['"]/g;

/** The files a module statically imports (relative specifiers only; `import type` and dynamic `import()` do not count). */
export function staticImports(root, rel) {
  const text = fs.readFileSync(path.join(root, rel), 'utf8');
  const out = [];
  for (const m of text.matchAll(IMPORT_RE)) {
    if (m[2]) continue; // import type / export type: erased
    const spec = m[4] ?? m[5];
    if (!spec || !spec.startsWith('.')) continue;
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
    for (const cand of [base, `${base}.ts`, `${base}/index.ts`]) {
      if (fs.existsSync(path.join(root, cand)) && fs.statSync(path.join(root, cand)).isFile()) { out.push(cand); break; }
    }
  }
  return out;
}

export function closure(root, entry) {
  const seen = new Set([entry]);
  const queue = [entry];
  while (queue.length) for (const dep of staticImports(root, queue.shift())) if (!seen.has(dep)) { seen.add(dep); queue.push(dep); }
  return [...seen];
}

function codeOf(line) {
  const t = line.trim();
  if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return '';
  return line.replace(/(^|\s)\/\/.*$/, '$1');
}

/** Every offence of the closure of `entry`: a host module inside it, a mention of a host entry point, `acquireHostRole('app'`. */
export function scan(root, entry = APP_ENTRY) {
  const files = closure(root, entry);
  const names = hostEntryPoints(root);
  const nameRe = new RegExp(`\\b(${names.join('|')})\\b`);
  const hits = [];
  for (const f of files) {
    if (HOST_MODULES.includes(f)) hits.push({ file: f, line: 0, kind: 'host-module-imported', text: `${f} is in the static closure of ${entry}` });
    fs.readFileSync(path.join(root, f), 'utf8').split('\n').forEach((line, i) => {
      const code = codeOf(line);
      if (!code || /^\s*import\b.*\bfrom\b/.test(code)) return;
      const m = nameRe.exec(code);
      if (m && !HOST_MODULES.includes(f)) hits.push({ file: f, line: i + 1, kind: `host-entry:${m[1]}`, text: line.trim() });
      if (/acquireHostRole\(\s*['"]app['"]/.test(code)) hits.push({ file: f, line: i + 1, kind: 'app-takes-host-lock', text: line.trim() });
    });
  }
  return { files, hits };
}

/** The ONE dynamic entry into the daemon module: `hostdBoot = await import('./hostd')` sits right after the app role's block, which ends in `return;` — the app never falls through to it. */
export function dynamicEntryGuarded(root) {
  const text = fs.readFileSync(path.join(root, APP_ENTRY), 'utf8');
  const imports = [...text.matchAll(/(?<!typeof )import\(\s*['"]\.\/hostd['"]\s*\)/g)];
  if (imports.length !== 1) return false;
  return /if \(ROLE === 'app'\) \{[\s\S]*?\n {8}return;\n {6}\}\n(?: *\/\/[^\n]*\n)*\s*hostdBoot = await import\('\.\/hostd'\);/.test(text) && (text.match(/hostdBoot = /g) ?? []).length === 1;
}

export function verdict(root) {
  const app = scan(root, APP_ENTRY);
  const daemon = scan(root, DAEMON_ENTRY);
  const positive = daemon.files.includes('src/main/host-services.ts');
  const problems = [];
  if (!positive) problems.push(`positive control failed: ${DAEMON_ENTRY} does not reach src/main/host-services.ts — the import scan is blind`);
  if (!dynamicEntryGuarded(root)) problems.push(`${APP_ENTRY}: the daemon module's dynamic import is not the single, post-\`return\` entry of the non-app role`);
  if (app.files.length < 20) problems.push(`the closure of ${APP_ENTRY} has only ${app.files.length} files — the import scan is blind`);
  return { clean: problems.length === 0 && app.hits.length === 0, problems, hits: app.hits, files: app.files.length };
}

/** Negative controls: each injection into a throwaway copy of src/ must read DIRTY. Returns the names that did NOT (empty = the gate bites). */
export function selfTest(root) {
  const injections = {
    'static host-services import': (t) => fs.appendFileSync(path.join(t, APP_ENTRY), "\nimport { startHostServices } from './host-services';\nvoid startHostServices;\n"),
    'a host start called by name': (t) => fs.appendFileSync(path.join(t, APP_ENTRY), '\nvoid startRepoSync();\n'),
    'the app takes the host lock': (t) => fs.appendFileSync(path.join(t, APP_ENTRY), "\nvoid acquireHostRole('app', lockDeps);\n"),
    'a second, unguarded daemon import': (t) => fs.appendFileSync(path.join(t, APP_ENTRY), "\nvoid import('./hostd');\n"),
    'a transitive import': (t) => { fs.appendFileSync(path.join(t, 'src/main/hostd-autostart.ts'), "\nimport './host-services';\n"); },
  };
  const missed = [];
  for (const [name, inject] of Object.entries(injections)) {
    const t = fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'no-app-host-'));
    try {
      for (const d of ['src/main', 'src/shared', 'src/cli', 'src/keeper', 'src/acces-mobile', 'src/slack-bot']) {
        if (fs.existsSync(path.join(root, d))) fs.cpSync(path.join(root, d), path.join(t, d), { recursive: true, filter: (p) => !p.endsWith('.test.ts') });
      }
      inject(t);
      if (verdict(t).clean) missed.push(name);
    } finally {
      fs.rmSync(t, { recursive: true, force: true });
    }
  }
  return missed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const root = args.includes('--root') ? path.resolve(args[args.indexOf('--root') + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (args.includes('--self-test')) {
    const missed = selfTest(root);
    console.log(missed.length ? `SELF-TEST FAIL: not caught: ${missed.join(', ')}` : 'SELF-TEST PASS: every injection read DIRTY');
    process.exit(missed.length ? 1 : 0);
  }
  const v = verdict(root);
  if (args.includes('--list')) console.log(`${v.files} file(s) in the closure of ${APP_ENTRY}`);
  for (const p of v.problems) console.log(`PROBLEM ${p}`);
  for (const h of v.hits) console.log(`${h.file}:${h.line} ${h.kind} ${h.text}`);
  console.log(v.clean ? 'CLEAN' : 'DIRTY');
  process.exit(v.clean ? 0 : 1);
}
