// #899 — the registry entries of the nouns `settings` and `account`: ONE entry per host method (the completeness test of #904 reads them).
// `settings list | get <key> | set <key> <value>` is the front over the key table (cli-settings-keys.ts); its entries here are the per-method verbs it calls.
import type { CliArgType, CliRegistryEntry } from './cli-registry.ts';

type Arg = CliRegistryEntry['args'][number];
const pos = (name: string, type: CliArgType, required = true): Arg => ({ name, type, required, positional: true });
/** An account argument: `-` (or absent) = « none » = the default login → null. */
const acct = (): Arg => ({ name: 'account', type: 'string', required: false, positional: true, default: null });
const target = (): Arg => ({ name: 'target', type: 'workspace', required: true, positional: true });
const e = (noun: string, verb: string, method: string, args: Arg[], help: string, o: { writes?: boolean; secret?: boolean; target?: boolean } = {}): CliRegistryEntry =>
  ({ noun, verb, method, args, writes: o.writes ?? false, secret: o.secret ?? false, targetRequired: o.target ?? false, help });

const s = (verb: string, method: string, help: string, args: Arg[] = [], o: Parameters<typeof e>[5] = {}): CliRegistryEntry => e('settings', verb, method, args, help, o);
const a = (verb: string, method: string, help: string, args: Arg[] = [], o: Parameters<typeof e>[5] = {}): CliRegistryEntry => e('account', verb, method, args, help, o);

const PATCH = (_what: string): Arg => pos('patch', 'json');

export const SETTINGS_ENTRIES: CliRegistryEntry[] = [
  s('model-defaults', 'modelDefaults', 'the two default models'),
  s('set-model-defaults', 'setModelDefaults', 'patch the default models', [PATCH('models')], { writes: true }),
  s('effort-defaults', 'effortDefaults', 'the two default reasoning efforts'),
  s('set-effort-defaults', 'setEffortDefaults', 'patch the default efforts', [PATCH('efforts')], { writes: true }),
  s('wait-judge', 'waitJudgeEnabled', 'are turn ends judged (« T\'attend »)'),
  s('set-wait-judge', 'setWaitJudgeEnabled', 'turn the judging of turn ends on / off', [pos('enabled', 'boolean')], { writes: true }),
  s('wait-judge-model', 'waitJudgeModel', 'the model that judges a turn end for « T\'attend »'),
  s('set-wait-judge-model', 'setWaitJudgeModel', 'choose the judging model (an unknown one is refused)', [pos('model', 'string')], { writes: true }),
  s('bloc-html', 'blocHtmlEnabled', 'is Bloc HTML on'),
  s('set-bloc-html', 'setBlocHtmlEnabled', 'turn Bloc HTML on / off', [pos('enabled', 'boolean')], { writes: true }),
  s('vague-delays', 'vagueDelays', 'the Vague endormie delays'),
  s('set-vague-delays', 'setVagueDelays', 'set both Vague endormie delays', [pos('delays', 'json')], { writes: true }),
  s('cleanup-delay', 'cleanupDelayDays', 'days after an archive before the automatic delete (0 = off)'),
  s('set-cleanup-delay', 'setCleanupDelayDays', 'set the automatic-delete delay in days (0 = off)', [pos('days', 'number')], { writes: true }),
  s('conge-delay', 'congeDelayHours', 'hours before the host releases a forgotten worker (0 = off)'),
  s('set-conge-delay', 'setCongeDelayHours', 'set the delay before the host releases a forgotten worker', [pos('hours', 'number')], { writes: true }),
  s('memory-guard', 'memoryGuard', 'the memory guard: thresholds, state, live MemAvailable'),
  s('set-memory-guard', 'setMemoryGuard', 'patch the memory guard settings', [PATCH('guard')], { writes: true }),
  s('acces-mobile', 'accesMobile', 'Accès mobile: settings, health, pairing'),
  s('set-acces-mobile', 'setAccesMobile', 'patch the Accès mobile settings', [PATCH('mobile')], { writes: true }),
  s('regenerate-acces-mobile-token', 'regenerateAccesMobileToken', 'new pairing token (the previous one is refused at once)', [], { writes: true }),
  s('slack-bot', 'slackBot', 'Bot slack: settings, health, which tokens are stored'),
  s('set-slack-bot', 'setSlackBot', 'patch the Bot slack settings', [PATCH('slack')], { writes: true }),
  s('set-slack-bot-token', 'setSlackBotToken', 'store a Slack token (bot | app | user), read from stdin', [pos('kind', 'string'), pos('token', 'string')], { writes: true, secret: true }),
  s('linear-key-source', 'getLinearKeySource', 'where the Linear key comes from (stored | env | none)'),
  s('check-linear-key', 'checkLinearKey', 'verify a Linear key against Linear, read from stdin', [pos('key', 'string')], { secret: true }),
  s('save-linear-key', 'saveLinearKey', 'store the Linear key, read from stdin', [pos('key', 'string')], { writes: true, secret: true }),
  s('clear-linear-key', 'clearLinearKey', 'forget the stored Linear key', [], { writes: true }),
  s('set-bus-switches', 'setBusSwitches', 'flip bus switches (the NEXT run freezes them)', [PATCH('switches')], { writes: true }),
  // #1187: the window's own preferences (served by the attached app)
  s('window-prefs', 'windowPrefs', "the window's preferences: sound, sidebar and transcript density, voice dictionary (needs the app open)"),
  s('set-window-pref', 'setWindowPref', 'set one window preference (needs the app open)', [pos('key', 'string'), pos('value', 'json')], { writes: true }),
];

export const ACCOUNT_ENTRIES: CliRegistryEntry[] = [
  a('list', 'listAccounts', 'the configured accounts'),
  a('replace', 'setAccounts', 'replace the whole account list (JSON array)', [pos('accounts', 'json')], { writes: true }),
  a('encrypted', 'isSecretStorageEncrypted', 'does this machine encrypt stored secrets'),
  a('secrets-state', 'getSecretsState', 'encrypted / plaintext state of the secrets file'),
  a('api-key-ids', 'listAccountApiKeyIds', 'ids of the accounts with an API key stored'),
  a('set-api-key', 'saveAccountApiKey', 'store an account\'s API key, read from stdin', [pos('account', 'string'), pos('key', 'string')], { writes: true, secret: true }),
  a('clear-api-key', 'clearAccountApiKey', 'remove an account\'s stored API key', [pos('account', 'string')], { writes: true }),
  a('base-url-ids', 'listAccountBaseUrlIds', 'ids of the accounts with a base URL stored'),
  a('set-base-url', 'saveAccountBaseUrl', 'store an account\'s ANTHROPIC_BASE_URL, read from stdin', [pos('account', 'string'), pos('url', 'string')], { writes: true, secret: true }),
  a('set-repo', 'setRepoAccount', 'the account new workspaces of a repo log in as (`-` clears)', [pos('repo', 'string'), acct()], { writes: true }),
  a('migrate', 'migrateWorkspaceAccount', 'move a workspace to another account (`-` = default login)', [target(), acct()], { writes: true, target: true }),
  a('usage', 'getAccountUsage', 'usage of one account', [pos('account', 'string')]),
  a('usage-all', 'getAllAccountUsage', 'usage of every account'),
  a('workspace-accounts', 'getWorkspaceAccounts', 'the account each workspace logs in as'),
  a('refresh', 'refreshAccounts', 'recompute workspace → account and refetch usage', [], { writes: true }),
  a('inheritables', 'listGlobalInheritables', 'what ~/.claude offers to inherit (skills, MCP servers)'),
  // #1187: the login terminal is drawn by the window (served by the attached app); `account login <account>` starts it
  a('login-stop', 'accountLoginStop', "stop an account's login terminal (needs the app open)", [pos('account', 'string')], { writes: true }),
  a('login-open-url', 'accountLoginOpenUrl', "open a claude.ai sign-in URL in an account's own login window (needs the app open)", [pos('account', 'string'), pos('url', 'string')], { writes: true }),
];

/** The front verbs of `settings` over the key table — documented, dispatched by src/cli/settings-cmd.ts (each calls the per-method entries above). */
export const SETTINGS_FRONT_VERBS: ReadonlyArray<{ verb: string; usage: string; help: string }> = [
  { verb: 'list', usage: 'orchestra settings list [--json]', help: 'every key with its type and current value' },
  { verb: 'get', usage: 'orchestra settings get <key> [--json]', help: 'one key\'s current value' },
  { verb: 'set', usage: 'orchestra settings set <key> <value> | set <secret-key> --stdin', help: 'change one key (a wrong type is refused naming the type)' },
];

/** Read-only methods the key table (`bus.*`, `log.level`) reads but whose registry entries are #901's (`bus switches`, `log level`; open point 6): the front calls them through THOSE entries. */
export const SETTINGS_READS_OWNED_BY_901: readonly string[] = ['busSwitches', 'logLevel'];

export const SETTINGS_ACCOUNT_REGISTRY_ENTRIES: CliRegistryEntry[] = [...SETTINGS_ENTRIES, ...ACCOUNT_ENTRIES];
