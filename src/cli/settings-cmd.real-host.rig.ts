// #899 criteria tests (one per numbered criterion of the ticket). The flow: `orchestra settings|account …` argv → runNounCommand (the CLI front the built bin runs) → a call gate that
// admits ONLY registry entries (what #904's /call does) → the REAL `apiHandlers` table over a scratch ORCHESTRA_HOME — the same handlers the window's Settings dialog invokes over IPC.
// Run by settings-cmd.test.ts under scripts/.r2-register.mjs (store.ts imports directory modules the plain suite loader cannot resolve). Criterion 4 = settings-secret-mutant.test.ts; the built-CLI rig + journal file = scripts/e2e-cli-settings.mjs.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-settings-'));
process.env.ORCHESTRA_HOME = path.join(home, '.orchestra');
process.env.HOME = home;
fs.mkdirSync(process.env.ORCHESTRA_HOME, { recursive: true });

const { initPlatform } = await import('../main/platform/index.ts');
initPlatform({
  kind: 'headless-cli-settings-test', broadcast: () => {}, broadcastPtyData: () => true, canBroadcast: () => false, isFocused: () => false, notify: () => {},
  openExternal: () => {}, showItemInFolder: () => {}, openPath: () => {}, openAccountLoginUrl: () => {}, closeAccountLogin: () => {},
  getUserDataDir: () => home, getLogsDir: () => `${home}/logs`, getAppVersion: () => '0.0.0-test', getAppMetrics: () => [],
  isEncryptionAvailable: () => false, encryptString: (s: string) => s, decryptString: (s: string) => s,
} as never);
const { store } = await import('../main/store.ts');
await (store as unknown as { load?: () => Promise<void> }).load?.();
const { apiHandlers } = await import('../main/api-handlers.ts');
const { runNounCommand } = await import('./settings-cmd.ts');
const { SETTINGS_ACCOUNT_REGISTRY_ENTRIES } = await import('../shared/cli-registry-settings.ts');
const { registryEntryForMethod } = await import('../shared/cli-registry.ts');
const { SETTINGS_READS_OWNED_BY_901 } = await import('../shared/cli-registry-settings.ts');
/** Until #901's entries are connected, the reads it owns (`busSwitches`, `logLevel`) are refused by the route: their rows read `?`. After the CONNECT this is empty. */
const notYet901 = SETTINGS_READS_OWNED_BY_901.filter((m) => !registryEntryForMethod(m));
const { SETTINGS_KEYS } = await import('../shared/cli-settings-keys.ts');
const { FRONTEND_ONLY_COMMANDS, HOST_API_METHODS } = await import('../shared/host-api-split.ts');

const { getLiveSwitches, setLiveSwitches } = await import('../main/bus-settings.ts');
// The `ui.*` keys (#1187) are the window's: the app's REAL action over the window's REAL order handler, on in-memory preferences.
const { windowActions } = await import('../main/window-actions.ts');
const { runWindowCommand } = await import('../renderer/window-commands.ts');
const prefs = { sound: 'knock', sidebar: { font: 11.5, rowH: 28, gap: 2 }, transcript: { font: 14, col: 1600 }, voiceDictionary: '' };
const appWindow = windowActions({
  command: async (c) => runWindowCommand(c, {
    isPanelOpen: () => false, setPanelOpen: () => {}, setDesignArmed: () => {}, addDesignPick: () => {}, refresh: () => {}, prefs: () => prefs, soundIds: () => ['knock', 'none'],
    setSound: (id) => void (prefs.sound = id), setSidebar: (n) => void (prefs.sidebar = n), setTranscript: (n) => void (prefs.transcript = n), setVoiceDictionary: (v) => void (prefs.voiceDictionary = v),
  }),
});
// `busSwitches` / `setBusSwitches` are served by their registrar (index.ts `bus:setSwitches`), not by the generic table: the same two functions that channel runs.
const handlers: Record<string, (...a: unknown[]) => Promise<unknown>> = {
  ...(apiHandlers as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>),
  busSwitches: async () => getLiveSwitches(),
  setBusSwitches: async (next: unknown) => { await setLiveSwitches(next as Record<string, boolean>); return getLiveSwitches(); },
  windowPrefs: async () => appWindow.windowPrefs(),
  setWindowPref: async (key: unknown, value: unknown) => appWindow.setWindowPref(key, value),
};
/** What the host journals (the REAL `appendCallJournal` line shape): one line per WRITE, never an argument. */
const journal: Array<{ method: string; outcome: 'ok' | 'refused'; reason?: string; caller: string | null }> = [];
const reached: string[] = [];
let stdin = '';
const { callRouteReply } = await import('../main/call-route-host.ts');
const { resolveHostHandler } = await import('../main/host-method-table.ts');
// The REAL route logic (#904: registry gate, arg validation, target resolution, journal rule) over the real handlers; only the transport (socket) is skipped.
const routeDeps = {
  verify: () => 'unregistered' as const, workspaces: () => store.workspaces,
  handlerFor: (m: string) => handlers[m] ?? resolveHostHandler(m, apiHandlers as unknown as Record<string, unknown>),
  journal: (l: { method: string; outcome: 'ok' | 'refused'; reason?: string; caller: string | null }) => void journal.push(l), now: () => Date.now(),
};
const deps = {
  readStdin: () => stdin,
  call: async (method: string, args: unknown[], target?: string) => {
    reached.push(method);
    const r = await callRouteReply({ method, args, ...(target ? { target } : {}) }, routeDeps as never);
    return r.ok ? { ok: true, result: r.result } : { ok: false, error: r.error };
  },
};
const run = (noun: 'settings' | 'account', argv: string[], input = '') => { stdin = input; return runNounCommand(noun, argv, deps); };

before(() => { journal.length = 0; });

test('1. settings list shows each key with type and current value; set with a wrong type is refused naming the type', async () => {
  const listed = await run('settings', ['list']);
  assert.equal(listed.exit, 0, listed.stderr);
  const readable = SETTINGS_KEYS.filter((k) => !notYet901.includes(k.getMethod)).map((k) => new RegExp(`^${k.key.replace(/\./g, '\\.')}\\s.*$`, 'm').exec(listed.stdout)?.[0] ?? '');
  assert.ok(readable.every((l) => l && !/\? \(|\s\?\s*$/.test(l)), `every key reads a real value:\n${listed.stdout}`);
  const models = (await handlers.modelDefaults()) as { workspace: string };
  for (const k of SETTINGS_KEYS) assert.match(listed.stdout, new RegExp(`^${k.key.replace(/\./g, '\\.')}\\s`, 'm'), `${k.key} is listed`);
  assert.match(listed.stdout, new RegExp(`^model\\.workspace\\s+string\\s+${models.workspace}\\s*$`, 'm'));
  assert.match(listed.stdout, /^bloc-html\s+bool \(true\|false\)\s+(true|false)\s*$/m);
  assert.match(listed.stdout, /^vague\.asleep-min\s+int 1…1440\s+\d+\s*$/m);
  const json = JSON.parse((await run('settings', ['list', '--json'])).stdout) as Array<{ key: string; type: string; value: string }>;
  assert.equal(json.length, SETTINGS_KEYS.length);
  const before = journal.length;
  for (const [key, value, type] of [['bloc-html', 'maybe', 'bool'], ['vague.asleep-min', '0', 'int'], ['vague.asleep-min', 'x', 'int'], ['memory-guard.admission-gb', 'lots', 'number'], ['effort.workspace', 'huge', 'enum']] as const) {
    const r = await run('settings', ['set', key, value]);
    assert.equal(r.exit, 2, `${key}=${value}`);
    assert.match(r.stderr, new RegExp(`${key.replace(/\./g, '\\.')} is a ${type}`), r.stderr);
  }
  assert.equal(journal.length, before, 'a refused set reached no setter');
  assert.equal((await run('settings', ['set', 'no.such', '1'])).exit, 2);
  assert.equal((await run('settings', ['set', 'log.level', 'debug'])).exit, 2, 'log.level has no host setter');
});

test('2. settings set changes what the window\'s Settings dialog reads', async () => {
  // The dialog reads through window.orchestra.<getter> → ipcMain → apiHandlers.<getter>: the very handlers read back here.
  assert.equal((await run('settings', ['set', 'model.workspace', 'claude-sonnet-4-6'])).exit, 0);
  assert.equal(((await handlers.modelDefaults()) as { workspace: string }).workspace, 'claude-sonnet-4-6');
  assert.equal((await run('settings', ['set', 'effort.spawned', 'high'])).exit, 0);
  assert.equal(((await handlers.effortDefaults()) as { spawned: string }).spawned, 'high');
  assert.equal((await run('settings', ['set', 'bloc-html', 'off'])).exit, 0);
  assert.equal(await handlers.blocHtmlEnabled(), false);
  const humanBefore = ((await handlers.vagueDelays()) as { humanMin: number }).humanMin;
  const r = await run('settings', ['set', 'vague.asleep-min', '7']);
  assert.equal(r.exit, 0, r.stderr);
  assert.deepEqual(await handlers.vagueDelays(), { asleepMin: 7, humanMin: humanBefore }, 'the other delay is untouched');
  assert.equal((await run('settings', ['set', 'bus.wake', 'true'])).exit, 0);
  assert.equal(((await handlers.busSwitches()) as { wake: boolean }).wake, true);
  // …and `get` agrees with the dialog.
  assert.equal((await run('settings', ['get', 'vague.asleep-min'])).stdout, '7');
  // A host-side refusal (critical must be below admission) is exit 1 and writes nothing.
  const bad = await run('settings', ['set', 'memory-guard.critical-gb', '99999']);
  assert.equal(bad.exit, 1, bad.stderr);
  assert.ok(journal.some((j) => j.method === 'setModelDefaults' && j.outcome === 'ok'), 'the write was journaled');
  // a window preference goes through the window's own setter, and the window's refusal comes back
  assert.equal((await run('settings', ['set', 'ui.sidebar.row-height', '24'])).exit, 0);
  assert.equal(prefs.sidebar.rowH, 24);
  const badSound = await run('settings', ['set', 'ui.sound', 'boom']);
  assert.ok(badSound.exit !== 0 && /no sound/.test(badSound.stderr), badSound.stderr);
  assert.equal(prefs.sound, 'knock');
});

test('3. a secret in argv is refused naming --stdin; via stdin it is stored, never printed, the journal line carries no value', async () => {
  const KEY = 'lin_api_RIGSECRET0123456789abcdef';
  const API = 'sk-ant-api03-RIGSECRET-0123456789abcdef';
  const URL = 'https://gateway-rigsecret.example.invalid';
  const seen = { out: '', err: '' };
  const track = (r: { stdout: string; stderr: string }) => { seen.out += r.stdout; seen.err += r.stderr; };
  const callsBefore = reached.length;
  for (const argv of [['settings', 'set', 'linear.key', KEY], ['settings', 'set', 'linear.key', '--value', KEY], ['account', 'set-api-key', 'acc1', API], ['account', 'set-base-url', 'acc1', URL], ['account', 'set-api-key', 'acc1', `--key=${API}`], ['settings', 'set-slack-bot-token', 'bot', 'xoxb-1234567890-abcdef']] as const) {
    const r = await run(argv[0], argv.slice(1) as string[]);
    track(r);
    assert.equal(r.exit, 2, argv.join(' '));
    assert.match(r.stderr, /--stdin/, argv.join(' '));
    assert.ok(![KEY, API, URL, 'xoxb-1234567890-abcdef'].some((s) => r.stderr.includes(s) || r.stdout.includes(s)), 'the refusal never echoes the value');
  }
  assert.equal(reached.length, callsBefore, 'a refused secret reached the host never');
  assert.equal((await run('settings', ['set', 'linear.key', '--stdin'], '')).exit, 2, 'empty stdin is refused, not stored as a blank');

  const jBefore = journal.length;
  for (const [noun, argv, input] of [['settings', ['set', 'linear.key', '--stdin'], `${KEY}\n`], ['account', ['set-api-key', 'acc1', '--stdin'], `${API}\n`], ['account', ['set-base-url', 'acc1', '--stdin'], `${URL}\n`]] as const) {
    const r = await run(noun, [...argv], input);
    track(r);
    assert.equal(r.exit, 0, r.stderr);
    assert.match(r.stdout, /stored/);
  }
  assert.equal(await handlers.getLinearKeySource(), 'stored');
  const secrets = await import('../main/secrets.ts');
  assert.equal(await secrets.getLinearApiKey(), KEY, 'stored exactly (one trailing newline dropped)');
  assert.equal(await secrets.getAccountApiKey('acc1'), API);
  assert.equal(await secrets.getAccountBaseUrl('acc1'), URL);
  assert.deepEqual(await handlers.listAccountApiKeyIds(), ['acc1']);
  for (const v of [KEY, API, URL]) {
    assert.ok(!seen.out.includes(v) && !seen.err.includes(v), 'the value is in no stream');
    assert.ok(!JSON.stringify(journal).includes(v), 'the journal line carries no value');
  }
  assert.deepEqual(journal.slice(jBefore).map((j) => j.method), ['saveLinearKey', 'saveAccountApiKey', 'saveAccountBaseUrl']);
  // `get` of a secret says stored / not set, never the value.
  assert.equal((await run('settings', ['get', 'linear.key'])).stdout, 'stored');
  const listed = await run('settings', ['list', '--json']);
  assert.ok(!listed.stdout.includes(KEY));
});

test('5. account verbs cover every account host method', async () => {
  const ACCOUNT_METHODS = HOST_API_METHODS.filter((m) => /account|SecretStorage|SecretsState|GlobalInheritables/i.test(m));
  assert.ok(ACCOUNT_METHODS.length >= 16, `the account host methods: ${ACCOUNT_METHODS.join(',')}`);
  const sample: Record<string, string[]> = { replace: ['[]'], 'set-api-key': ['acc9', '--stdin'], 'set-base-url': ['acc9', '--stdin'], 'clear-api-key': ['acc9'], 'set-repo': ['/nonexistent-repo', '-'], migrate: ['no-ws', '-'], usage: ['acc9'] };
  for (const method of ACCOUNT_METHODS) {
    const entry = SETTINGS_ACCOUNT_REGISTRY_ENTRIES.find((e) => e.noun === 'account' && e.method === method);
    assert.ok(entry, `${method} has an \`account\` verb`);
    // The verb really reaches its method (through the front, not by a table lookup).
    const calls: string[] = [];
    const r = await runNounCommand('account', [entry.verb, ...(sample[entry.verb] ?? [])], { readStdin: () => 'v\n', call: async (m) => { calls.push(m); return { ok: true, result: undefined }; } });
    assert.equal(r.exit, 0, `${entry.verb}: ${r.stderr}`);
    assert.deepEqual(calls, [method], entry.verb);
  }
  // every method behind a settings key is a registered host method (or a window action, #1187) too
  for (const k of SETTINGS_KEYS) for (const m of [k.getMethod, k.setMethod]) if (m) {
    assert.ok(HOST_API_METHODS.includes(m) || m in FRONTEND_ONLY_COMMANDS, `${m} is a host method or a window action`);
    assert.ok(registryEntryForMethod(m) || notYet901.includes(m), `${m} is a registry entry of CLI_REGISTRY (or a read #901 owns)`);
  }
});
