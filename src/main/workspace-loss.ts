// #352 (spec #349) — what deleting a workspace's directory would LOSE. Read-only (GIT_OPTIONAL_LOCKS=0): the directory and
// every repository nested in it, found on disk (a metarepo's stacks are gitignored). Unknown is never clean: any error is a reason.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { isHostGeneratedPath } from '../shared/workspace-cleanup.ts';
import { VERIFIED_FANOUT_MARKER, VERIFIED_FANOUT_SKILL_NAME } from '../shared/verified-fanout-skill.ts';

const run = promisify(execFile);

export interface RepoRecord {
  /** Relative to the workspace directory; `.` = the directory itself. */
  path: string;
  /** null = detached HEAD. */
  branch: string | null;
  /** null = no commit yet. */
  head: string | null;
  /** `worktree`: linked to a repository OUTSIDE the directory (its branches survive). `clone`: its history dies with the directory. */
  kind: 'worktree' | 'clone';
  commonDir: string;
}

export interface LossCheck {
  lost: string[];
  repos: RepoRecord[];
}

/** An inherited GIT_DIR & co would redirect every probe to another repository. */
function gitEnv(): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|NAMESPACE|CEILING_DIRECTORIES)$/.test(k)));
  return { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
}

export async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await run('git', ['-c', 'core.fsmonitor=false', ...args], { cwd, env: gitEnv(), maxBuffer: 256 * 1024 * 1024, timeout: 300_000 });
  return stdout;
}

/** Stdout, or null on exit 1 (`rev-parse -q --verify` / `symbolic-ref -q`: « no such ref »). Anything else throws. */
async function gitMaybe(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await git(cwd, args)).trim();
  } catch (e) {
    if ((e as { code?: unknown }).code === 1) return null;
    throw e;
  }
}

const errorLine = (e: unknown): string => {
  const x = e as { stderr?: string; message?: string };
  return (x.stderr?.trim() || x.message || String(e)).split('\n')[0];
};

const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent + path.sep);
const listed = (files: string[]): string => `(${files.length}): ${files.slice(0, 3).join(', ')}${files.length > 3 ? ', …' : ''}`;

/** Every directory holding a `.git`, every bare repository and every other file under `root`. Symlinks are never followed. */
async function walk(root: string, lost: string[]): Promise<{ repos: string[]; bare: string[]; files: string[] }> {
  const repos: string[] = [];
  const bare: string[] = [];
  const files: string[] = [];
  const queue = [''];
  for (let i = 0; i < queue.length; i++) {
    const rel = queue[i];
    try {
      const entries = await readdir(path.join(root, rel), { withFileTypes: true });
      const has = (name: string, dir: boolean): boolean => entries.some((e) => e.name === name && e.isDirectory() === dir);
      if (rel && has('HEAD', false) && has('objects', true) && has('refs', true)) bare.push(rel);
      for (const e of entries) {
        const child = rel ? `${rel}/${e.name}` : e.name;
        if (e.name === '.git') repos.push(rel || '.');
        else if (e.isDirectory()) queue.push(child);
        else files.push(child);
      }
    } catch (e) {
      lost.push(`cannot read ${rel || '.'}: ${errorLine(e)}`);
    }
  }
  return { repos, bare, files };
}

async function ownsVerifiedFanout(root: string): Promise<boolean> {
  try {
    const dir = path.join(root, '.claude', 'skills', VERIFIED_FANOUT_SKILL_NAME);
    if ((await lstat(dir)).isSymbolicLink()) return false;
    const text = await readFile(path.join(dir, 'SKILL.md'), 'utf8');
    return text.split('\n').some((l) => l.startsWith(`<!-- ${VERIFIED_FANOUT_MARKER}`));
  } catch {
    return false;
  }
}

/** `git status -z` → [XY, path] (a rename's original path is skipped). */
function parseStatus(out: string): Array<[string, string]> {
  const parts = out.split('\0');
  const entries: Array<[string, string]> = [];
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue;
    const xy = parts[i].slice(0, 2);
    entries.push([xy, parts[i].slice(3)]);
    if (xy.includes('R') || xy.includes('C')) i++;
  }
  return entries;
}

/** `skip-worktree` / `assume-unchanged` hide an edit from `git status`: compare those files with the index by content. */
async function hiddenEdits(dir: string): Promise<string[]> {
  const marked = (await git(dir, ['ls-files', '-v', '-z'])).split('\0').filter((l) => /^[a-zS] /.test(l)).map((l) => l.slice(2));
  const edited: string[] = [];
  for (const p of marked) {
    if (!existsSync(path.join(dir, p))) continue; // a sparse checkout: absent, nothing to lose
    if ((await git(dir, ['hash-object', '--', p])) !== (await git(dir, ['rev-parse', `:${p}`]))) edited.push(p);
  }
  return edited;
}

/** A clone's history dies with its directory. */
async function checkHistory(dir: string, rel: string, lost: string[]): Promise<void> {
  // `refs/orchestra/*` = the host's own pause snapshots.
  const unpushed = (await git(dir, ['rev-list', '-n1', '--exclude=refs/stash', '--exclude=refs/orchestra/*', '--all', '--not', '--remotes'])).trim();
  if (unpushed) lost.push(`commits on no remote in ${rel} (${unpushed.slice(0, 8)})`);
}

async function checkRepo(root: string, rel: string, nested: ReadonlySet<string>, hostFile: ((p: string) => boolean) | null, lost: string[]): Promise<RepoRecord> {
  const dir = path.join(root, rel);
  const [top, gitDir, common] = (await git(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir'])).split('\n');
  // A broken `.git` makes git answer for the PARENT repository: that would read as clean.
  if ((await realpath(top)) !== dir) throw new Error(`not a repository of its own (git answers for ${top})`);
  const commonDir = await realpath(common);
  const kind: RepoRecord['kind'] = (await realpath(gitDir)) !== commonDir && !inside(commonDir, root) ? 'worktree' : 'clone';

  const prefix = rel === '.' ? '' : `${rel}/`;
  const dirty = parseStatus(await git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none']))
    .filter(([xy, p]) => !(hostFile?.(p)) && !(xy === '??' && p.endsWith('/') && nested.has(prefix + p.slice(0, -1))))
    .map(([, p]) => p);
  dirty.push(...(await hiddenEdits(dir)).filter((p) => !(hostFile?.(p))));
  if (dirty.length) lost.push(`modified or untracked files in ${rel} ${listed(dirty)}`);

  const head = await gitMaybe(dir, ['rev-parse', '-q', '--verify', 'HEAD']);
  const branch = await gitMaybe(dir, ['symbolic-ref', '-q', '--short', 'HEAD']);

  if (kind === 'worktree') {
    // Its branches and stashes live in the outside repository; only a detached commit can be orphaned.
    if (branch === null && head !== null && !(await git(dir, ['for-each-ref', '--count=1', '--contains', head, 'refs/heads', 'refs/remotes'])).trim()) {
      lost.push(`detached commit ${head.slice(0, 8)} in ${rel} is on no branch and no remote`);
    }
  } else {
    await checkHistory(dir, rel, lost);
    if ((await gitMaybe(dir, ['rev-parse', '-q', '--verify', 'refs/stash'])) !== null) lost.push(`stash in ${rel}`);
    const outside = (await git(dir, ['worktree', 'list', '--porcelain']))
      .split('\n')
      .filter((l) => l.startsWith('worktree '))
      .map((l) => l.slice('worktree '.length))
      .filter((wt) => wt !== commonDir && !inside(wt, root) && existsSync(path.join(wt, '.git')));
    if (outside.length) lost.push(`clone ${rel} has worktrees outside the workspace ${listed(outside)}`);
  }
  return { path: rel, branch, head, kind, commonDir };
}

/** `noRepo`: a scratch workspace — a directory with no repository, where every file the host did not write is work. */
export async function checkWorkspaceLoss(worktreePath: string, opts: { noRepo?: boolean } = {}): Promise<LossCheck> {
  const lost: string[] = [];
  const repos: RepoRecord[] = [];
  let root: string;
  try {
    root = await realpath(worktreePath);
  } catch (e) {
    return { lost: [`the workspace directory cannot be read: ${errorLine(e)}`], repos };
  }
  const found = await walk(root, lost);
  const nested = new Set(found.repos.filter((r) => r !== '.'));
  const ownsSkill = await ownsVerifiedFanout(root);
  const hostFile = (p: string): boolean => isHostGeneratedPath(p, ownsSkill);

  if (!found.repos.includes('.')) {
    if (!opts.noRepo) lost.push('git error in .: not a git repository');
    else {
      const files = found.files.filter((f) => !hostFile(f) && ![...nested].some((n) => f.startsWith(`${n}/`)));
      if (files.length) lost.push(`files in a workspace with no repository ${listed(files)}`);
    }
  }
  for (const rel of found.repos) {
    try {
      repos.push(await checkRepo(root, rel, nested, rel === '.' ? hostFile : null, lost));
    } catch (e) {
      lost.push(`git error in ${rel}: ${errorLine(e)}`);
    }
  }
  for (const rel of found.bare) {
    try {
      await checkHistory(path.join(root, rel), rel, lost);
    } catch (e) {
      lost.push(`git error in the bare repository ${rel}: ${errorLine(e)}`);
    }
  }
  return { lost, repos };
}
