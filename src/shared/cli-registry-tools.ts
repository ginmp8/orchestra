// #900 (CLI 2/10, spec #890, ADR 0016) — the workspace-tools nouns of the CLI registry: `repo`, `review`, `ticket`. One entry per host method; the grammar, the help and the
// /call route's write journal (`writes`) are generated from these rows by #904's machinery. Consumers (#903) read `TOOLS_REGISTRY_ENTRIES`.
import type { CliArg, CliRegistryEntry } from './cli-registry.ts';

const arg = (name: string, type: CliArg['type'], required = true, positional = true): CliArg => ({ name, type, required, positional });

/** Arg names are the `OrchestraAPI` parameter names (pinned by the test): the entry's order IS the handler's. A row. `targetRequired` rows take the workspace as TARGET (id, branch or handle, resolved by the host) — it is not in `args`. */
const row = (
  noun: string,
  verb: string,
  method: string,
  help: string,
  o: { args?: CliArg[]; writes?: boolean; target?: boolean } = {},
): CliRegistryEntry => ({ noun, verb, method, args: o.args ?? [], writes: o.writes ?? false, secret: false, targetRequired: o.target ?? false, help });

const REPO = arg('repoPath', 'string');

export const REPO_ENTRIES: readonly CliRegistryEntry[] = [
  row('repo', 'add', 'addRepo', 'Register a git repository (absolute path) with Orchestra.', { args: [arg('absPath', 'string')], writes: true }),
  row('repo', 'remove', 'removeRepo', 'Un-register a repository; refused while it still has workspaces.', { args: [arg('absPath', 'string')], writes: true }),
  row('repo', 'list', 'listRepos', 'List the registered repositories, in sidebar order.'),
  row('repo', 'reorder', 'reorderRepos', 'Persist a new repository order: the full list of repo paths, first to last.', { args: [arg('orderedPaths', 'string[]')], writes: true }),
  row('repo', 'sync', 'syncRepoBase', "Fetch and fast-forward one repository's base branch now.", { args: [REPO], writes: true }),
  row('repo', 'sync-states', 'listRepoSyncStates', "Every repository's base-branch sync state, as the sidebar pill shows it."),
  row('repo', 'branches', 'listRepoBranches', 'Local branches of a registered repository.', { args: [REPO] }),
  row('repo', 'default-branch', 'setRepoDefaultBranch', 'Set the branch new workspaces of the repository are cut from.', { args: [REPO, arg('branch', 'string')], writes: true }),
  row('repo', 'scripts', 'getRepoScripts', "The repository's setup / run / archive scripts.", { args: [REPO] }),
  row('repo', 'set-scripts', 'setRepoScripts', "Replace the repository's scripts; --scripts takes JSON {setup?, run?, archive?}.", { args: [REPO, arg('scripts', 'json', true, false)], writes: true }),
  row('repo', 'setup-retry', 'retrySetup', "Re-run the repository's setup script in the workspace's worktree.", { writes: true, target: true }),
  row('repo', 'setup-log', 'readSetupLog', "The captured output of the workspace's last setup-script run.", { target: true }),
];

export const REVIEW_ENTRIES: readonly CliRegistryEntry[] = [
  row('review', 'stats', 'getDiffStats', "Additions / deletions / files of the workspace's diff against its base.", { target: true }),
  row('review', 'sizes', 'getWorktreeSizes', 'On-disk size of every workspace worktree.'),
  row('review', 'diff', 'getReviewDiff', 'The raw unified diff the review pane shows; --scope base = against the base branch, else uncommitted.', { args: [arg('scope', 'string', false, false)], target: true }),
  row('review', 'staged-diff', 'getStagedDiff', 'What is currently staged (git diff --cached).', { target: true }),
  row('review', 'apply-patch', 'applyReviewPatch', 'Stage or unstage hunks / paths; --input takes JSON {mode: "stage"|"unstage", patch?, paths?}.', { args: [arg('input', 'json', true, false)], writes: true, target: true }),
  row('review', 'send', 'sendReviewToAgent', "Deliver a composed review to the workspace's agent as one revision turn.", { args: [arg('prompt', 'string')], writes: true, target: true }),
  row('review', 'checks', 'findChecks', "The branch's latest CI run state.", { target: true }),
  row('review', 'fix-checks', 'fixChecks', "Hand the branch's failing CI run to the workspace's agent to fix.", { writes: true, target: true }),
  row('review', 'branches', 'listBranches', "Local branches of the workspace's repository.", { target: true }),
  row('review', 'switch-branch', 'switchBranch', "Switch the workspace's worktree to another branch.", { args: [arg('branch', 'string')], writes: true, target: true }),
];

export const TICKET_ENTRIES: readonly CliRegistryEntry[] = [
  row('ticket', 'list', 'listTickets', 'The pinned Linear tickets (the sidebar Tickets section).'),
  row('ticket', 'refresh', 'refreshTickets', 'Re-fetch every pinned ticket from Linear and return the list.', { writes: true }),
  row('ticket', 'remove', 'removeTicket', 'Un-pin a ticket by identifier; never touches the issue in Linear.', { args: [arg('identifier', 'string')], writes: true }),
  row('ticket', 'spawn', 'spawnFromTicket', 'Create a workspace + agent for a pinned ticket in the repository, as the Tickets button does.', { args: [arg('identifier', 'string'), REPO], writes: true }),
];

/** Frozen v1 (#900): the registry rows of the `repo`, `review` and `ticket` nouns. */
export const TOOLS_REGISTRY_ENTRIES: readonly CliRegistryEntry[] = [...REPO_ENTRIES, ...REVIEW_ENTRIES, ...TICKET_ENTRIES];
