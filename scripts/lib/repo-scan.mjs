// #1154 — what `pnpm run check:repo` must cover: the `scripts/check-*.mjs` gates and the tests that scan the sources.
// A new one that scripts/repo-checks.json neither lists nor excludes (with a reason) fails src/shared/repo-checks.test.ts.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const TEST_FILE = /^(src|scripts)\/.*\.test\.(ts|tsx|mjs)$/;
const CHECK_SCRIPT = /^scripts\/check-[^/]*\.mjs$/;
const READS = /\b(readFileSync|readdirSync|readFile|readdir|globSync|cpSync)\b|['"`]ls-files['"`]/;
const SOURCE_EXT = /\.(ts|tsx|mjs|cjs|js|css|sh|json|md|yml|html)$/;
const SOURCE_DIR = /\b(join|resolve)\([^)\n]*['"`](src|scripts|docs|\.github)(\/[\w./-]*)?['"`]/;
// a folder above the test's own, walked: `resolve(<this file's folder>, '..')` then readdirSync
const PARENT_DIR = /\b(join|resolve)\([^\n]*(import\.meta|__dirname|\bhere\b|\bHERE\b)[^\n]*['"]\.\.(\/\.\.)*\/?['"]|new URL\(\s*['"]\.\.(\/\.\.)*\/?['"]/;

/** Tracked and not-yet-committed files (ignored ones left out), repo-relative. */
export function repoFiles(root) {
  return execFileSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean).filter((f) => fs.existsSync(path.join(root, f)));
}

/** True when the test reads files of the repo: a quoted path naming one (resolved from the test's folder or one above), or a walk of a source folder. */
export function scansSources(file, text, files) {
  if (!READS.test(text)) return false;
  const code = text
    .replace(/^\s*(import|export)\b[^;]*?\bfrom\s*['"][^'"]+['"];?/gm, '')
    .replace(/\bimport\(\s*['"][^'"]+['"]\s*\)/g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  if (SOURCE_DIR.test(code) || (/\breaddirSync\(/.test(code) && PARENT_DIR.test(code))) return true;
  const dirs = [];
  for (let d = path.posix.dirname(file); ; d = path.posix.dirname(d)) { dirs.push(d); if (d === '.') break; }
  const literals = [...code.matchAll(/(['"`])((?:(?!\1)[^\n\\])+)\1/g)].map((m) => m[2]);
  // a path given in pieces: join(here, '..', 'preload', 'index.ts')
  const pieces = [...code.matchAll(/(?:,\s*(['"])[\w@.-]+\1){2,}/g)].map((m) => [...m[0].matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]).join('/'));
  for (const raw of [...literals, ...pieces]) {
    const literal = raw.replace(/^\$\{[^}]*\}\//, '');
    if (!SOURCE_EXT.test(literal) || !/^[\w@./-]+$/.test(literal)) continue;
    if (dirs.some((d) => { const c = path.posix.join(d, literal); return c !== file && files.has(c); })) return true;
  }
  return false;
}

/** Everything that has to be listed or excluded: `{ checks, tests }`, repo-relative and sorted. */
export function inventory(root) {
  const all = repoFiles(root);
  const set = new Set(all);
  return {
    checks: all.filter((f) => CHECK_SCRIPT.test(f)).sort(),
    tests: all.filter((f) => TEST_FILE.test(f) && scansSources(f, fs.readFileSync(path.join(root, f), 'utf8'), set)).sort(),
  };
}

/** One line per problem of the list against the repo: a file neither listed nor excluded, a stale or doubled entry, an exclusion with no reason. */
export function listProblems(list, root, found = inventory(root)) {
  const problems = [];
  const listed = [...list.checks, ...list.tests];
  const excluded = Object.entries(list.excluded ?? {});
  const covered = new Set([...listed, ...excluded.map(([f]) => f)]);
  for (const f of [...found.checks, ...found.tests]) if (!covered.has(f)) problems.push(`${f}: neither in the list nor excluded — add it to scripts/repo-checks.json (in "checks"/"tests", or in "excluded" with the reason)`);
  for (const f of listed) if (!fs.existsSync(path.join(root, f))) problems.push(`${f}: listed but the file does not exist`);
  for (const [f, reason] of excluded) {
    if (!String(reason ?? '').trim()) problems.push(`${f}: excluded with no reason`);
    if (!fs.existsSync(path.join(root, f))) problems.push(`${f}: excluded but the file does not exist`);
    if (listed.includes(f)) problems.push(`${f}: both listed and excluded`);
  }
  for (const f of new Set(listed.filter((x, i) => listed.indexOf(x) !== i))) problems.push(`${f}: listed twice`);
  return problems;
}

export const readList = (root) => JSON.parse(fs.readFileSync(path.join(root, 'scripts/repo-checks.json'), 'utf8'));
