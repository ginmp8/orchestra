// Used by hermetic-test.mjs: in an agent session, only the tests of what the branch changed run locally; the PR's CI runs the others.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { refusesFullSuite } from './full-suite-guard.mjs';

const isTest = (f) => /\.test\.[cm]?[jt]sx?$/.test(f);
const stem = (f) => path.basename(f).replace(/\.test(?=\.)/, '').replace(/\.[^.]+$/, '');

/** The test files neither edited nor testing an edited source beside them (`foo.test.ts`, `foo-host.test.ts` for `foo.ts`). Repo-relative paths. */
export function untouchedTests(files, changed) {
  const edited = new Set(changed);
  const sources = changed.filter((f) => !isTest(f)).map((f) => ({ dir: path.dirname(f), stem: stem(f) }));
  return files.filter((f) => isTest(f) && !edited.has(f)
    && !sources.some((s) => s.dir === path.dirname(f) && (stem(f) === s.stem || stem(f).startsWith(`${s.stem}-`))));
}

/** Everything the branch changed since it left master, committed or not; null = unknown. */
export function changedFiles(root) {
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const list = (...a) => git(...a).split('\0').filter(Boolean);
  try {
    const base = git('merge-base', 'HEAD', 'origin/master').trim();
    return [...list('diff', '--name-only', '-z', base), ...list('ls-files', '--others', '--exclude-standard', '-z')];
  } catch { return null; }
}

/** The refusal text, or null = run. */
export function refuseUntouched(args, { env, root, cwd, changed = changedFiles }) {
  if (!refusesFullSuite(env) || env.ALL_TESTS === '1') return null;
  const files = args.filter((a) => !a.startsWith('-')).map((a) => path.relative(root, path.resolve(cwd, a))).filter((f) => !f.startsWith('..'));
  if (!files.some(isTest)) return null;
  const list = changed(root);
  if (!list) return null;
  const drop = untouchedTests(files, list);
  if (!drop.length) return null;
  const keep = files.filter((f) => isTest(f) && !drop.includes(f));
  return `Refused, nothing ran: ${drop.length} of ${files.length} test file(s) are not tests of what this branch changed; the PR's CI runs them.
Not yours: ${drop.slice(0, 8).join(' ')}${drop.length > 8 ? ` … +${drop.length - 8}` : ''}
${keep.length ? `Run: node scripts/hermetic-test.mjs ${keep.join(' ')}` : 'None of these is yours: push and let the CI answer.'}
A file the CI reports red: ALL_TESTS=1 node scripts/hermetic-test.mjs <that file>`;
}
