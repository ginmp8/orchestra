// A run whose tickets live in SEVERAL repositories: the run's repository table (`state.repos`), each ticket's own repository (`ticket.repo`), and what a ticket's steps read of them.
// A single-repository run has no table: every helper answers `state.repo` / `state.target`, unchanged. Leaf module (no fs): imported by the state, the loop, the start and the verbs.
import type { FanoutState } from './fanout-state.ts';

/** One repository of a multi-repository run: the branch its tickets merge into, the local checkout the loop reads it from and cuts worktrees from (absent until the host made it), and the short name it was asked by (a metarepo stack). */
export interface RunRepo { target: string; path?: string; name?: string }
/** A repository the run may name: `owner/name`, no segment that walks a path (it becomes a directory). */
export const isRepoSlug = (v: string): boolean => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(v) && v.split('/').every((s) => s !== '.' && s !== '..');
/** Keyed by `owner/name`, as written in `--repos`. */
export type RunRepos = Record<string, RunRepo>;

/** `state.repo` / `state.target` of a multi-repository run: no such repository and no such branch exist, so a read that forgets the ticket fails loudly instead of acting on the wrong repository. */
export const PER_TICKET_REPO = 'per-ticket/per-ticket';
export const PER_TICKET_TARGET = 'orchestra-per-ticket-target';

type Repos = Pick<FanoutState, 'repo' | 'target' | 'repos' | 'tickets'>;

export const isMultiRepo = (s: Pick<FanoutState, 'repos'>): boolean => !!s.repos;
/** The table key `value` names: an `owner/name` (any case) or the short name it was asked by. null = not one of the run's. */
export function repoKeyOf(repos: RunRepos, value: string): string | null {
  const v = value.trim().toLowerCase();
  return Object.keys(repos).find((k) => k.toLowerCase() === v) ?? Object.keys(repos).find((k) => repos[k].name?.toLowerCase() === v) ?? null;
}
/** The repository of `ticket`: its own in a multi-repository run (null = none recorded), else the run's. */
export function repoOfTicket(s: Repos, ticket: string): string | null {
  return s.repos ? s.tickets[ticket]?.repo ?? null : s.repo;
}
/** The branch `ticket` merges into. A multi-repository ticket with no known repository has NO target: never a guess. */
export function targetOfTicket(s: Repos, ticket: string): string {
  if (!s.repos) return s.target;
  const repo = s.tickets[ticket]?.repo;
  const row = repo ? s.repos[repo] : undefined;
  return row ? row.target : PER_TICKET_TARGET;
}
/** The state as `ticket` reads it: `repo` / `target` are its own. READ ONLY — never write a view back. A single-repository run gets `s` itself. */
export function ticketView<S extends Repos>(s: S, ticket: string): S {
  return s.repos ? { ...s, repo: repoOfTicket(s, ticket) ?? PER_TICKET_REPO, target: targetOfTicket(s, ticket) } : s;
}
/** The run's repositories, each with its target — `[state.repo, state.target]` alone for a single-repository run. */
export function runReposOf(s: Repos): Array<{ repo: string | null; target: string }> {
  return s.repos ? Object.entries(s.repos).map(([repo, r]) => ({ repo, target: r.target })) : [{ repo: s.repo, target: s.target }];
}
/** `owner/name#12` in a multi-repository run (two repositories number their pull requests apart), `#12` otherwise. */
export function prLabel(s: Repos, ticket: string, pr: number): string {
  return s.repos ? `${repoOfTicket(s, ticket) ?? '?'}#${pr}` : `#${pr}`;
}

/** The loop's « reopened once » counter of a ticket's pull request. */
export function reopenKey(s: Repos, ticket: string, pr: number): string {
  return s.repos ? `reopen:${prLabel(s, ticket, pr)}` : `reopen:${pr}`;
}

/** The ports a ticket's steps act through: its repository's in a multi-repository run, the run's own otherwise. A ticket with no repository has none — never another one's. */
export function portsOf<F = never, G = never>(deps: { forge?: F; git?: G; repoPorts?: (repo: string) => { forge?: F; git?: G } }, s: Repos, ticket: string): { forge: F; git: G } {
  if (!s.repos) return { forge: deps.forge as F, git: deps.git as G };
  const repo = s.tickets[ticket]?.repo;
  if (!repo || !deps.repoPorts) throw new Error(repo ? `no ports for the repository ${repo} of ${ticket}` : `${ticket}: no repository recorded in a run over several repositories`);
  return deps.repoPorts(repo) as { forge: F; git: G };
}
