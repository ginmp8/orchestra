// #904 (CLI 1/10, spec #890, ADR 0016) — the ONE registry the `orchestra <noun> <verb> [target] [--flags]` grammar is generated from.
// One entry per host method / push subscription (`HOST_API_METHODS` / `HOST_PUSH_SUBSCRIPTIONS`, host-api-split.ts); help, parsing and the host's
// `/call` route (src/main/call-route-host.ts) all read it. cli-registry.test.ts: every host member is registered or in PENDING_METHODS, and no entry names a non-host member.

/** `workspace` / `workspace[]` are resolved by the HOST (id, branch name or handle), never by the CLI. */
export type CliArgType = 'string' | 'number' | 'boolean' | 'string[]' | 'workspace' | 'workspace[]';

export interface CliArg {
  /** Flag name (`--name`) for a non-positional arg; the placeholder in help for a positional one. */
  name: string;
  type: CliArgType;
  required: boolean;
  positional: boolean;
  /** Value sent when an optional arg is absent (e.g. `unread` → true). */
  default?: boolean | number | string | null;
}

export interface CliRegistryEntry {
  noun: string;
  verb: string;
  /** A `HOST_API_METHODS` member or an `on*` member of `HOST_PUSH_SUBSCRIPTIONS`. */
  method: string;
  /** In HANDLER order. When `targetRequired`, args[0] is the target (positional, type `workspace`): the route fills it from the request's `target`. */
  args: readonly CliArg[];
  /** A write is journaled (`orchestra log calls`); a read leaves nothing. */
  writes: boolean;
  /** An argument is a secret: stdin only, never argv, never echoed (later tickets; false for every `workspace` verb). */
  secret: boolean;
  /** Acts on a session / workspace: refused without a target (never "myself by accident"). */
  targetRequired: boolean;
  help: string;
}

/** One line per noun for `orchestra --help`; a noun is listed once it has an entry. */
export const NOUN_HELP: Readonly<Record<string, string>> = {
  workspace: 'Create, archive, rename, re-parent, reorder workspaces; manage their inbox',
  agent: 'Drive an agent session: send, interrupt, rewind, history, queue, model',
  bus: 'The fleet bus: snapshot, runs, switches',
  run: 'A run: pause, resume, release',
  gate: 'Human decision gates',
  repo: 'Repos: add, remove, sync, branches, setup scripts',
  account: 'Accounts: list, set, migrate, usage',
  settings: 'Every setting: list, get, set',
  ticket: 'Pinned Linear tickets',
  review: 'Diffs, review patches, CI checks',
  sandbox: 'Sandbox import, eject, backup, control',
  browser: 'The embedded browser',
  slack: 'The Slack bot',
  fanout: 'The fanout loop',
  resources: 'CPU, memory, disk, watchers',
  insights: 'Self-tune runs, reports and lessons',
  hostd: 'The daemon host',
  log: 'The host log and the call journal',
};

const T = (): CliArg => ({ name: 'target', type: 'workspace', required: true, positional: true });

const e = (
  noun: string,
  verb: string,
  method: string,
  help: string,
  o: { args?: readonly CliArg[]; writes: boolean; target?: boolean },
): CliRegistryEntry => ({
  noun,
  verb,
  method,
  args: [...(o.target ? [T()] : []), ...(o.args ?? [])],
  writes: o.writes,
  secret: false,
  targetRequired: o.target === true,
  help,
});

export const CLI_REGISTRY: readonly CliRegistryEntry[] = [
  e('workspace', 'list', 'listWorkspaces', 'List every workspace (id, name, branch, status)', { writes: false }),
  e('workspace', 'create-scratch', 'createScratchWorkspace', 'Create a scratch workspace (no repo, no branch)', { writes: true }),
  e('workspace', 'create-orchestrator', 'createOrchestratorWorkspace', 'Create an orchestrator workspace (its own run)', { writes: true }),
  e('workspace', 'archive', 'archiveWorkspace', 'Archive a workspace and its subtree (kept, hidden, session stopped)', { writes: true, target: true }),
  e('workspace', 'unarchive', 'unarchiveWorkspace', 'Restore an archived workspace and its subtree', { writes: true, target: true }),
  e('workspace', 'rename', 'renameBranch', 'Rename a workspace (pins the name like the sidebar rename)', {
    writes: true,
    target: true,
    args: [{ name: 'name', type: 'string', required: true, positional: true }],
  }),
  e('workspace', 'reorder', 'reorderWorkspaces', 'Set the sidebar order: the listed workspaces, first to last', {
    writes: true,
    args: [{ name: 'workspaces', type: 'workspace[]', required: true, positional: true }],
  }),
  e('workspace', 'reparent', 'setWorkspaceParent', 'Move a workspace under --parent (omit --parent: make it top-level)', {
    writes: true,
    target: true,
    args: [{ name: 'parent', type: 'workspace', required: false, positional: false, default: null }],
  }),
  e('workspace', 'seen', 'markSeen', 'Mark a workspace seen (clears its unread bell)', { writes: true, target: true }),
  e('workspace', 'unread', 'setUnread', 'Mark a workspace unread (--unread=false clears it)', {
    writes: true,
    target: true,
    args: [{ name: 'unread', type: 'boolean', required: false, positional: false, default: true }],
  }),
  e('workspace', 'inbox', 'listInbox', 'List the messages held in a workspace inbox', { writes: false, target: true }),
  e('workspace', 'inbox-release', 'releaseInboxMessage', 'Release one held inbox message (addressed by its exact text)', {
    writes: true,
    target: true,
    args: [{ name: 'text', type: 'string', required: true, positional: true }],
  }),
  e('workspace', 'inbox-refuse', 'refuseInboxMessage', 'Refuse one held inbox message (addressed by its exact text)', {
    writes: true,
    target: true,
    args: [{ name: 'text', type: 'string', required: true, positional: true }],
  }),
  e('workspace', 'inbox-release-all', 'releaseAllInboxMessages', 'Release every message held in a workspace inbox', { writes: true, target: true }),
];

/** Host methods / push subscriptions with no entry yet. A later ticket registers its methods and removes exactly them from here; #903 deletes the list. */
export const PENDING_METHODS: readonly string[] = [
  'addRepo',
  'removeRepo',
  'listRepos',
  'listRepoSyncStates',
  'syncRepoBase',
  'reorderRepos',
  'listRepoBranches',
  'setRepoDefaultBranch',
  'getEnvStatus',
  'getBusDivergence',
  'getLinearKeySource',
  'checkLinearKey',
  'saveLinearKey',
  'clearLinearKey',
  'getUsage',
  'busSnapshot',
  'busListRuns',
  'busSwitches',
  'busCapSummary',
  'setBusSwitches',
  'busHumanGates',
  'resolveHumanGate',
  'pauseOverview',
  'memoryBanner',
  'appUpdateState',
  'relaunchInstalled',
  'claudeCodeUpdateState',
  'runClaudeCodeUpdate',
  'ackClaudeCodeUpdate',
  'watchersStatus',
  'pausePause',
  'pauseResume',
  'pauseRelease',
  'listAccounts',
  'setAccounts',
  'isSecretStorageEncrypted',
  'getSecretsState',
  'listAccountApiKeyIds',
  'saveAccountApiKey',
  'listAccountBaseUrlIds',
  'saveAccountBaseUrl',
  'clearAccountApiKey',
  'setRepoAccount',
  'migrateWorkspaceAccount',
  'getAccountUsage',
  'getAllAccountUsage',
  'getWorkspaceAccounts',
  'refreshAccounts',
  'listGlobalInheritables',
  'logPath',
  'logLevel',
  'log',
  'createWorkspace',
  'deleteWorkspace',
  'deleteWorkspaces',
  'importToSandbox',
  'ejectFromSandbox',
  'backupSandbox',
  'setActiveWorkspace',
  'queuePrompt',
  'removeQueuedPrompt',
  'flushQueuedPrompts',
  'restartAgent',
  'agentSdkSend',
  'agentSdkRunBash',
  'agentSdkStatus',
  'agentSdkInterrupt',
  'agentSdkQueueRemove',
  'agentSdkQueueEdit',
  'agentSdkQueueMove',
  'agentSdkQueueCoalesce',
  'agentSdkClear',
  'agentSdkRewind',
  'agentSdkRewindPreview',
  'agentSdkFork',
  'agentSdkPermissionReply',
  'agentSdkAnswerableReply',
  'agentSdkSetModel',
  'agentSdkSetEffort',
  'agentSdkSetPermissionMode',
  'agentSdkSetRemoteControl',
  'agentSdkMcpStatus',
  'agentSdkMcpToggle',
  'agentSdkMcpReconnect',
  'agentSdkMcpRefresh',
  'agentSdkMcpAuth',
  'agentSdkHistory',
  'agentSdkDefaultModel',
  'agentSdkOpenTaskTranscript',
  'agentSdkStopTask',
  'agentSdkBackgroundTasks',
  'agentSkills',
  'agentModels',
  'sandboxControlState',
  'takeSandboxControl',
  'getDiffStats',
  'getWorktreeSizes',
  'sampleResources',
  'findChecks',
  'fixChecks',
  'getReviewDiff',
  'getStagedDiff',
  'applyReviewPatch',
  'sendReviewToAgent',
  'listTickets',
  'modelDefaults',
  'setModelDefaults',
  'effortDefaults',
  'setEffortDefaults',
  'blocHtmlEnabled',
  'setBlocHtmlEnabled',
  'fleetHost',
  'setFleetHost',
  'vagueDelays',
  'setVagueDelays',
  'vagueMarks',
  'relanceVague',
  'memoryGuard',
  'setMemoryGuard',
  'accesMobile',
  'setAccesMobile',
  'regenerateAccesMobileToken',
  'slackBot',
  'setSlackBot',
  'setSlackBotToken',
  'refreshTickets',
  'removeTicket',
  'spawnFromTicket',
  'listBranches',
  'switchBranch',
  'getRepoScripts',
  'setRepoScripts',
  'retrySetup',
  'readSetupLog',
  'listSelfTuneRuns',
  'startSelfTune',
  'getSelfTuneOutput',
  'listSelfTuneReports',
  'readSelfTuneLessons',
  'onHumanGatesUpdate',
  'onMemoryBanner',
  'onAppUpdate',
  'onClaudeCodeUpdate',
  'onWatchersUpdate',
  'onPauseOverviewUpdate',
  'onAccountLoginRequest',
  'onSandboxControl',
  'onVagueMarks',
  'onSelfTuneUpdate',
  'onSelfTuneOutput',
  'onTicketsUpdate',
  'onInboxUpdate',
  'onWorkspaceUpdate',
  'onWorkspaceRemoved',
  'onWorkspacesRemoved',
  'onWorkspacesDeleteProgress',
  'onWorkspaceFocus',
  'onAgentFinished',
  'onAgentNeedsInput',
  'onAgentTool',
  'onAgentContext',
  'onAgentEvent',
  'onRepoSyncState',
  'onUsageUpdate',
  'onAccountUsageUpdate',
  'onWorkspaceAccountsUpdate',
  'onReposUpdate',
];

const byMethod = new Map(CLI_REGISTRY.map((x) => [x.method, x]));
export const registryEntryForMethod = (method: string): CliRegistryEntry | undefined => byMethod.get(method);
export const registryEntry = (noun: string, verb: string): CliRegistryEntry | undefined => CLI_REGISTRY.find((x) => x.noun === noun && x.verb === verb);
export const registryNouns = (): string[] => [...new Set(CLI_REGISTRY.map((x) => x.noun))];
