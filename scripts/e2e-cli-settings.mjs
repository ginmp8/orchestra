// #899 — `orchestra settings …` / `orchestra account …` END TO END on a SCRATCH home: the BUILT CLI (dist-electron/cli.js) → a unix socket serving `/call` (callRouteReply → the REAL apiHandlers table → the REAL call journal) → the REAL store + keystore.
// No app, no claude, no network; never the user's settings. The route here is the frozen contract of #904's POST /call, NOT its code (NOT composed with it until the CONNECT): set CLI_SETTINGS_ROUTE=real later.
// Run (after `pnpm run build:cli`): node --experimental-strip-types --no-warnings --import ./scripts/.r2-register.mjs scripts/e2e-cli-settings.mjs [tree]  → one JSON, RC 0 = all arms ok
//   list / wrong_type ★ / set_dialog_reads ★ (the window's getters read what the CLI wrote) / secret_argv ★ (refused, exit 2, --stdin named, journal untouched, host never reached) /
//   secret_stdin ★ (stored, never printed, the journal line carries no value) / account_verbs / leak_scan ★ (the secret is in no file of the home but the keystore)
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkScratch } from './.scratch-guard.mjs';

const TREE = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const BASE = process.env.E2E_HOME ?? path.join(process.env.TMPDIR ?? os.tmpdir(), 'e2e-cli-settings');
const home = path.join(BASE, 'h-' + process.pid);
const g = checkScratch(home, BASE);
if (!g.ok) { console.log(JSON.stringify({ ok: false, error: `SAFETY: ${g.clause} ${g.detail}` })); process.exit(3); }
fs.rmSync(home, { recursive: true, force: true });
fs.mkdirSync(path.join(home, '.orchestra'), { recursive: true });
process.env.ORCHESTRA_HOME = path.join(home, '.orchestra');
process.env.HOME = home;
delete process.env.CLAUDE_CONFIG_DIR;
const CLI = path.join(TREE, 'dist-electron', 'cli.js');
if (!fs.existsSync(CLI)) { console.log(JSON.stringify({ ok: false, error: `${CLI} missing — pnpm run build:cli` })); process.exit(3); }

const LINEAR = 'lin_api_RIGSECRET0123456789abcdef';
const APIKEY = 'sk-ant-api03-RIGSECRET-0123456789abcdef';
const BASEURL = 'https://gateway-rigsecret.example.invalid';
const SECRETS = [LINEAR, APIKEY, BASEURL];
const leaks = (t) => SECRETS.some((s) => t.includes(s));

const { initPlatform } = await import(`${TREE}/src/main/platform/index.ts`);
initPlatform({
  kind: 'headless-e2e-cli-settings', broadcast: () => {}, broadcastPtyData: () => true, canBroadcast: () => false, isFocused: () => false, notify: () => {},
  openExternal: () => {}, showItemInFolder: () => {}, openPath: () => {}, openAccountLoginUrl: () => {}, closeAccountLogin: () => {},
  getUserDataDir: () => home, getLogsDir: () => `${home}/logs`, getAppVersion: () => '0.0.0-e2e-cli-settings', getAppMetrics: () => [],
  isEncryptionAvailable: () => false, encryptString: (s) => s, decryptString: (s) => s,
});
const { store } = await import(`${TREE}/src/main/store.ts`);
await store.load?.();
const { apiHandlers } = await import(`${TREE}/src/main/api-handlers.ts`);
const { getLiveSwitches, setLiveSwitches } = await import(`${TREE}/src/main/bus-settings.ts`);
const secrets = await import(`${TREE}/src/main/secrets.ts`);
const { SETTINGS_READS_OWNED_BY_901 } = await import(`${TREE}/src/shared/cli-registry-settings.ts`);
const { registryEntryForMethod } = await import(`${TREE}/src/shared/cli-registry.ts`);
// the reads #901 owns (busSwitches, logLevel) are refused by the route until its entries are connected: their rows read `?`
const notYet901 = SETTINGS_READS_OWNED_BY_901.filter((m) => !registryEntryForMethod(m));
const { SETTINGS_KEYS } = await import(`${TREE}/src/shared/cli-settings-keys.ts`);

// The `ui.*` keys (#1187) are the window's: the app's REAL action over the window's REAL order handler, on in-memory preferences.
const { windowActions } = await import(`${TREE}/src/main/window-actions.ts`);
const { runWindowCommand } = await import(`${TREE}/src/renderer/window-commands.ts`);
const prefs = { sound: 'knock', sidebar: { font: 11.5, rowH: 28, gap: 2 }, transcript: { font: 14, col: 1600 }, voiceDictionary: '' };
const appWindow = windowActions({
  command: async (c) => runWindowCommand(c, {
    isPanelOpen: () => false, setPanelOpen: () => {}, setDesignArmed: () => {}, addDesignPick: () => {}, refresh: () => {}, prefs: () => prefs, soundIds: () => ['knock', 'none'],
    setSound: (id) => { prefs.sound = id; }, setSidebar: (n) => { prefs.sidebar = n; }, setTranscript: (n) => { prefs.transcript = n; }, setVoiceDictionary: (v) => { prefs.voiceDictionary = v; },
  }),
});
// The registrar-owned pair (index.ts `bus:setSwitches`) — the same two functions that channel runs.
const handlers = { ...apiHandlers, busSwitches: async () => getLiveSwitches(), setBusSwitches: async (n) => { await setLiveSwitches(n); return getLiveSwitches(); }, windowPrefs: async () => appWindow.windowPrefs(), setWindowPref: async (k, v) => appWindow.setWindowPref(k, v) };
const { callRouteReply } = await import(`${TREE}/src/main/call-route-host.ts`);
const { resolveHostHandler } = await import(`${TREE}/src/main/host-method-table.ts`);
const { appendCallJournal, readCallJournal } = await import(`${TREE}/src/main/call-journal.ts`);
const routeDeps = { verify: () => 'unregistered', workspaces: () => store.workspaces, handlerFor: (m) => handlers[m] ?? resolveHostHandler(m, apiHandlers), journal: appendCallJournal, now: () => Date.now() };
let hostReached = 0;
const sock = path.join(home, 'orch.sock');
const server = http.createServer((req, res) => {
  let data = '';
  req.on('data', (c) => { data += c; });
  req.on('end', async () => {
    hostReached++;
    const out = req.url === '/call' ? await callRouteReply(JSON.parse(data || '{}'), routeDeps) : { ok: false, error: 'no such route' };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(out));
  });
});
await new Promise((r) => server.listen(sock, r));

const cli = (stdin, ...args) => new Promise((resolve) => {
  const child = execFile(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH, HOME: home, ORCHESTRA_SOCK: sock, NO_COLOR: '1' }, cwd: home, encoding: 'utf8' },
    (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr }));
  child.stdin.end(stdin ?? '');
});
const journal = () => readCallJournal();
const arms = [];
const arm = (name, star, ok, detail = {}) => arms.push({ arm: name, star, ok: !!ok, ...detail });

// ---- list: every key, type, current value
const list = await cli('', 'settings', 'list');
arm('list', false, list.code === 0 && SETTINGS_KEYS.every((k) => new RegExp(`^${k.key.replace(/\./g, '\\.')}\\s`, 'm').test(list.stdout)) && list.stdout.split('\n').filter((l) => /\?\s*\(/.test(l)).every((l) => SETTINGS_KEYS.some((k) => notYet901.includes(k.getMethod) && l.startsWith(k.key + ' '))), { code: list.code });
arm('list_json', false, JSON.parse((await cli('', 'settings', 'list', '--json')).stdout || '[]').length === SETTINGS_KEYS.length);

// ---- a wrong type is refused naming the type, nothing is written
const j0 = journal().length;
const wrong = [await cli('', 'settings', 'set', 'bloc-html', 'maybe'), await cli('', 'settings', 'set', 'vague.asleep-min', 'soon'), await cli('', 'settings', 'set', 'effort.workspace', 'huge'), await cli('', 'settings', 'set', 'vague.asleep-min', '7.5')];
arm('wrong_type', true, wrong.every((r) => r.code === 2) && /int/.test(wrong[3].stderr) && /bool/.test(wrong[0].stderr) && /int/.test(wrong[1].stderr) && /enum/.test(wrong[2].stderr) && journal().length === j0, { codes: wrong.map((r) => r.code) });

// ---- set changes what the window's Settings dialog reads (its getters ARE these handlers over IPC)
const sets = [
  await cli('', 'settings', 'set', 'model.workspace', 'claude-sonnet-4-6'),
  await cli('', 'settings', 'set', 'effort.workspace', 'high'),
  await cli('', 'settings', 'set', 'bloc-html', 'off'),
  await cli('', 'settings', 'set', 'vague.asleep-min', '7'),
  await cli('', 'settings', 'set', 'bus.wake', 'true'),
];
arm('set_dialog_reads', true,
  sets.every((r) => r.code === 0)
  && (await handlers.modelDefaults()).workspace === 'claude-sonnet-4-6'
  && (await handlers.effortDefaults()).workspace === 'high'
  && (await handlers.blocHtmlEnabled()) === false
  && (await handlers.vagueDelays()).asleepMin === 7
  && (await handlers.busSwitches()).wake === true
  && journal().length === j0 + 5, { codes: sets.map((r) => r.code) });
arm('get_agrees', false, (await cli('', 'settings', 'get', 'vague.asleep-min')).stdout.trim() === '7');

// ---- a secret in argv: refused, exit 2, --stdin named, the host is never reached, the journal is untouched
const j1 = journal().length;
const reached1 = hostReached;
const argvCases = [['settings', 'set', 'linear.key', LINEAR], ['account', 'set-api-key', 'acc1', APIKEY], ['account', 'set-base-url', 'acc1', BASEURL], ['account', 'set-api-key', 'acc1', `--api-key=${APIKEY}`], ['settings', 'set', 'linear.key', LINEAR, '--stdin']];
const argvRuns = [];
// a decoy on stdin: a build that ignored the argv refusal would STORE it (and reach the host) instead of failing on an empty stdin
for (const c of argvCases) argvRuns.push(await cli('decoy-not-a-secret\n', ...c));
arm('secret_argv', true, argvRuns.every((r) => r.code === 2 && /--stdin/.test(r.stderr) && !leaks(r.stdout + r.stderr)) && journal().length === j1 && hostReached === reached1, { codes: argvRuns.map((r) => r.code) });

// ---- via stdin: stored, never printed, the journal line carries no value
const viaStdin = [await cli(`${LINEAR}\n`, 'settings', 'set', 'linear.key', '--stdin'), await cli(`${APIKEY}\n`, 'account', 'set-api-key', 'acc1', '--stdin'), await cli(`${BASEURL}\n`, 'account', 'set-base-url', 'acc1', '--stdin')];
const jl = journal().slice(j1);
arm('secret_stdin', true,
  viaStdin.every((r) => r.code === 0 && !leaks(r.stdout + r.stderr) && /stored/.test(r.stdout))
  && (await secrets.getLinearApiKey()) === LINEAR && (await secrets.getAccountApiKey('acc1')) === APIKEY && (await secrets.getAccountBaseUrl('acc1')) === BASEURL
  && jl.map((l) => l.method).join() === 'saveLinearKey,saveAccountApiKey,saveAccountBaseUrl' && jl.every((l) => l.outcome === 'ok') && !leaks(JSON.stringify(jl)), { codes: viaStdin.map((r) => r.code) });
const got = await cli('', 'settings', 'get', 'linear.key');
arm('secret_get_hidden', true, got.code === 0 && got.stdout.trim() === 'stored' && !leaks(got.stdout));
arm('secret_empty_stdin', true, (await cli('', 'settings', 'set', 'linear.key', '--stdin')).code === 2 && (await secrets.getLinearApiKey()) === LINEAR);

// ---- account verbs over the real handlers
const accList = await cli('', 'account', 'list', '--json');
arm('account_list', false, accList.code === 0 && Array.isArray(JSON.parse(accList.stdout)));
const ids = await cli('', 'account', 'api-key-ids', '--json');
arm('account_api_key_ids', false, ids.code === 0 && JSON.parse(ids.stdout).includes('acc1'));
arm('account_clear_key', false, (await cli('', 'account', 'clear-api-key', 'acc1')).code === 0 && !(await secrets.accountApiKeyIds()).includes('acc1'));
arm('account_unknown_verb', false, (await cli('', 'account', 'nope')).code === 2);

// ---- leak scan: the secret values sit in the keystore file only
const keystore = path.join(home, 'orchestra', 'secrets.json');
const hits = [];
const walk = (d) => { for (const n of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, n.name); if (n.isSymbolicLink() || p === sock) continue; if (n.isDirectory()) walk(p); else if (p !== keystore && leaks(fs.readFileSync(p, 'latin1'))) hits.push(path.relative(home, p)); } };
walk(home);
arm('leak_scan', true, hits.length === 0, { hits });

server.close();
const bad = arms.filter((a) => !a.ok).map((a) => a.arm);
const verdict = { tree: TREE, ok: bad.length === 0, bad, arms: arms.length, route: '#904 callRouteReply + appendCallJournal', detail: process.env.E2E_VERBOSE ? arms : undefined };
console.log(JSON.stringify(verdict, null, 1));
fs.rmSync(home, { recursive: true, force: true });
process.exit(verdict.ok ? 0 : 1);
