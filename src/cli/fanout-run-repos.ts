// `orchestra fanout run --repos <stack|owner/name[@branch],…>` — the repositories of a run whose tickets live in several. A bare word is a STACK of the metarepo (`stacks.config` of the workspace: its URL and branch);
// `owner/name` takes its default branch from the forge; `@branch` overrides either. Every refusal is `[run-repos]`, before anything is spawned.
import fs from 'node:fs';
import path from 'node:path';
import { SeatRefusal, SAFE_BRANCH } from '../shared/fanout-state.ts';
import { isRepoSlug, type RunRepos } from '../shared/fanout-repos.ts';
import type { Exec } from '../shared/fanout-loop-live-git.ts';
import { repoOfRemoteUrl } from './fanout-run-live.ts';

const refuse = (why: string): never => { throw new SeatRefusal('run-repos', why); };

/** Where the stacks are declared: the workspace's own `stacks.config`, else the one on the default branch of its `origin` (a checkout older than the file). null = this repository declares none. */
async function stacksSource(exec: Exec, cwd: string): Promise<string[] | null> {
  const top = await exec('git', ['rev-parse', '--show-toplevel'], { cwd });
  if (top.code !== 0) return null;
  const file = path.join(top.stdout.trim(), 'stacks.config');
  if (fs.existsSync(file)) return ['-f', file];
  const blob = 'origin/HEAD:stacks.config';
  return (await exec('git', ['cat-file', '-e', blob], { cwd })).code === 0 ? [`--blob=${blob}`] : null;
}

async function stackNames(exec: Exec, cwd: string, src: string[]): Promise<string[]> {
  const r = await exec('git', ['config', ...src, '--name-only', '--get-regexp', '^stack\\..*\\.url$'], { cwd });
  return r.code === 0 ? r.stdout.split('\n').flatMap((l) => { const m = /^stack\.(.+)\.url$/.exec(l.trim()); return m ? [m[1]] : []; }) : [];
}

/** A stack's repository and branch. A `stack.<name>.url` in the clone's own git config wins over the file (the metarepo's factory setup writes the HTTPS form there). */
async function stackRepo(exec: Exec, cwd: string, src: string[] | null, name: string): Promise<{ repo: string; branch: string }> {
  if (!src) return refuse(`${JSON.stringify(name)} is not owner/name, and this workspace's repository has no stacks.config to read a stack from`);
  const get = async (key: string, from: string[]): Promise<string> => { const r = await exec('git', ['config', ...from, '--get', `stack.${name}.${key}`], { cwd }); return r.code === 0 ? r.stdout.trim() : ''; };
  const url = (await get('url', [])) || (await get('url', src));
  if (!url) return refuse(`unknown stack ${JSON.stringify(name)} (stacks.config declares: ${(await stackNames(exec, cwd, src)).join(', ') || 'none'})`);
  const repo = repoOfRemoteUrl(url);
  if (!repo) return refuse(`stack ${name}: ${JSON.stringify(url.slice(0, 80))} is not a GitHub repository`);
  return { repo, branch: await get('branch', src) };
}

export async function resolveRunRepos(exec: Exec, cwd: string, flag: string): Promise<RunRepos> {
  const entries = flag.split(',').map((x) => x.trim()).filter(Boolean);
  if (!entries.length) return refuse('--repos needs at least one stack or owner/name');
  const out: RunRepos = {};
  let src: string[] | null | undefined;
  for (const entry of entries) {
    const [named, override, ...rest] = entry.split('@');
    if (rest.length || (override !== undefined && !SAFE_BRANCH.test(override))) return refuse(`${JSON.stringify(entry.slice(0, 80))}: expected <stack|owner/name>[@branch]`);
    let repo = named, branch = override ?? '', stack: string | undefined;
    if (!named.includes('/')) {
      src ??= await stacksSource(exec, cwd);
      const s = await stackRepo(exec, cwd, src, named);
      repo = s.repo; branch ||= s.branch; stack = named;
    }
    if (!isRepoSlug(repo)) return refuse(`${JSON.stringify(named.slice(0, 80))} is not owner/name`);
    if (!branch) { // never guessed: what the forge says the default branch is
      const gh = await exec('gh', ['repo', 'view', repo, '--json', 'defaultBranchRef', '-q', '.defaultBranchRef.name'], { cwd });
      branch = gh.code === 0 ? gh.stdout.trim() : '';
      if (!branch) return refuse(`cannot read the default branch of ${repo} (${gh.stderr.trim().slice(0, 160) || 'no answer'}): name it, ${entry}@<branch>`);
    }
    if (!SAFE_BRANCH.test(branch)) return refuse(`${repo}: ${JSON.stringify(branch.slice(0, 80))} is not a branch name`);
    const key = Object.keys(out).find((k) => k.toLowerCase() === repo.toLowerCase());
    if (key) { if (out[key].target !== branch) return refuse(`${repo} is named twice with two branches (${out[key].target}, ${branch})`); continue; }
    out[repo] = { target: branch, ...(stack ? { name: stack } : {}) };
  }
  return out;
}

/** The same repositories with the same targets (order, case of the slug and short names aside). */
export function sameRepos(a: RunRepos, b: RunRepos): boolean {
  const norm = (r: RunRepos): string => Object.entries(r).map(([k, v]) => `${k.toLowerCase()} ${v.target}`).sort().join('\n');
  return norm(a) === norm(b);
}
