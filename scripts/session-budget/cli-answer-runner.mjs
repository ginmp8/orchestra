// One CLI-answer rig run (#897), INSIDE the session-budget containment (harness.mjs `runCliAnswerArm`): the REAL session path
// (agent-sdk.ts `sdkSend` → real keeper → real `claude` CLI against the fake API, zero tokens) parks a REAL permission request and a
// REAL AskUserQuestion of agent A; agent B answers through the PRODUCTION answer path (`answerForHuman` → the production `apiHandlers`
// table = the window dialog's handlers). A answering its own request is refused, the request stays parked.
// The /call route (#904) is not on this branch: the journal line is what the route writes from the outcome, collected here until
// CONNECT swaps in `appendCallJournal`.
//   mutant (src rewrite, mutants.mjs `ca-no-self-approval`): the self-approval check removed → the `self` clause must go RED.
// Last stdout line: `{"cliAnswer": {...}}`.
import fs from 'node:fs';
import path from 'node:path';
import { register } from 'node:module';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const cfg = JSON.parse(process.env.SB_CONFIG ?? '{}');
const { REPO, root, mutant = null, timeoutMs = 90_000 } = cfg;
const HERE = path.join(REPO, 'scripts', 'session-budget');

const { assertScratch } = await import(`${HERE}/scratch-guard.mjs`);
const home = path.join(root, 'home');
const orchHome = path.join(root, 'orchestra');
const cfgDir = path.join(home, '.claude');
if (!Array.isArray(cfg.live) || cfg.live.length === 0) throw new Error('cli-answer-runner: cfg.live is absent or empty — refusing to run without the scratch guard\'s live list');
for (const [label, p] of [['HOME', home], ['ORCHESTRA_HOME', orchHome], ['CLAUDE_CONFIG_DIR', cfgDir]]) assertScratch(label, p, root, cfg.live);
fs.mkdirSync(cfgDir, { recursive: true });
fs.mkdirSync(orchHome, { recursive: true });
process.env.HOME = home;
process.env.ORCHESTRA_HOME = orchHome;
process.env.CLAUDE_CONFIG_DIR = cfgDir;

const repoDir = path.join(root, 'repo');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lastUser = (msgs) => JSON.stringify([...(msgs ?? [])].reverse().find((m) => m.role === 'user')?.content ?? '');
const ASK = (n) => ({ questions: [{ question: `Which branch (${n})?`, header: 'Branch', multiSelect: false, options: [{ label: `main-${n}`, description: 'the trunk' }, { label: `dev-${n}`, description: 'the integration branch' }] }] });

// the mutant rewrites src as it loads
if (mutant) register(pathToFileURL(`${HERE}/mutants.mjs`).href, { parentURL: import.meta.url, data: { mutant } });
const { startFakeApi } = await import(`${HERE}/fake-anthropic-api.mjs`);
fs.mkdirSync(repoDir, { recursive: true });
fs.writeFileSync(path.join(repoDir, 'README.md'), '# cli-answer rig\n');
execFileSync('git', ['init', '-q'], { cwd: repoDir });
execFileSync('git', ['add', '.'], { cwd: repoDir });
execFileSync('git', ['-c', 'user.email=rig@invalid', '-c', 'user.name=rig', 'commit', '-qm', 'init'], { cwd: repoDir });
const api = await startFakeApi({
  apiPort: cfg.apiPort, proxyPort: cfg.proxyPort, keepMessages: true,
  reply: (rec) => {
    if (!(rec.tools > 0)) return undefined;
    const last = lastUser(rec.messages);
    if (last.includes('tool_result')) return { text: 'REPLY-AFTER-TOOL' };
    const perm = /PROMPT-PERM-([A-Z0-9]+)/.exec(last);
    if (perm) return { toolUse: { name: 'Bash', input: { command: `touch ${repoDir}/perm-${perm[1]}.ran`, description: `touch perm-${perm[1]}.ran` } } };
    const ask = /PROMPT-ASK-(\d)/.exec(last);
    if (ask) return { toolUse: { name: 'AskUserQuestion', input: ASK(ask[1]) } };
    return { text: 'REPLY-UNROUTED' };
  },
});
if (api.proxyUrl !== process.env.HTTPS_PROXY || process.env.NODE_USE_ENV_PROXY !== '1') {
  throw new Error(`cli-answer-runner: not routed through the recording proxy (HTTPS_PROXY=${process.env.HTTPS_PROXY}, proxy=${api.proxyUrl})`);
}
delete process.env.NODE_USE_ENV_PROXY;
delete process.env.ANTHROPIC_AUTH_TOKEN;
Object.assign(process.env, {
  ANTHROPIC_BASE_URL: api.url,
  ANTHROPIC_API_KEY: 'sk-ant-api03-cli-answer-rig-fake-key-not-real',
  HTTPS_PROXY: api.proxyUrl, HTTP_PROXY: api.proxyUrl, https_proxy: api.proxyUrl, http_proxy: api.proxyUrl,
  NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
});

const keeperSrc = path.join(REPO, 'dist-electron', 'keeper.js');
if (!fs.existsSync(keeperSrc)) throw new Error('dist-electron/keeper.js missing — run `pnpm run build:keeper` (harness.ensureBuilt does)');
fs.mkdirSync(path.join(orchHome, 'bin'), { recursive: true });
fs.copyFileSync(keeperSrc, path.join(orchHome, 'bin', 'keeper.js'));

const { initPlatform } = await import(`${REPO}/src/main/platform/index.ts`);
let turnEnds = 0;
let errorEvent = null;
const events = [];
initPlatform({
  kind: 'headless-cli-answer-rig',
  broadcast: (channel, wsId, ev) => {
    if (channel !== 'agent:event' || !ev) return;
    events.push(ev);
    if (ev.type === 'turn-end') turnEnds++;
    if (ev.type === 'error' && !errorEvent) errorEvent = ev;
  },
  broadcastPtyData: () => true, canBroadcast: () => false, isFocused: () => false,
  notify: () => {}, openExternal: () => {}, showItemInFolder: () => {}, openPath: () => {},
  openAccountLoginUrl: () => {}, closeAccountLogin: () => {},
  getUserDataDir: () => orchHome, getLogsDir: () => `${orchHome}/logs`, getAppVersion: () => '0.0.0-cli-answer-rig',
  getAppMetrics: () => [], isEncryptionAvailable: () => false, encryptString: (s) => s, decryptString: (s) => s,
});

const { store } = await import(`${REPO}/src/main/store.ts`);
const sdk = await import(`${REPO}/src/main/agent-sdk.ts`);
const keeper = await import(`${REPO}/src/main/keeper-client.ts`);
const { apiHandlers } = await import(`${REPO}/src/main/api-handlers.ts`);
const { answerForHuman } = await import(`${REPO}/src/main/cli-answer.ts`);

const A = 'ws-answer-a'; // the agent whose requests are answered
const B = 'ws-answer-b'; // the agent answering
await store.load?.();
for (const id of [A, B]) {
  await store.upsertWorkspace({
    id, name: id, kind: 'scratch', repoPath: '', worktreePath: repoDir,
    status: 'idle', createdAt: Date.now(), hasInput: true, sdkPermissionMode: 'default', // `default`: a Bash call PARKS
  });
}

const deadline = Date.now() + timeoutMs;
async function until(pred, what) {
  while (!pred()) {
    if (errorEvent) throw new Error(`agent error event: ${errorEvent.message}`);
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${what}`);
    await sleep(25);
  }
}
const live = () => sdk.sdkLiveAnswerables(A) ?? [];
const parkedPerm = () => live().find((a) => a.type === 'permission-request' && a.name === 'Bash');
const parkedAsk = () => live().find((a) => a.type === 'permission-request' && a.name === 'AskUserQuestion');
const ran = (n) => fs.existsSync(path.join(repoDir, `perm-${n}.ran`));
const toolResults = () => api.requests.filter((r) => r.type === 'model' && r.tools > 0 && lastUser(r.messages).includes('tool_result'));
const lastToolResult = () => { const r = toolResults().slice(-1)[0]; return r ? lastUser(r.messages) : null; };

// the call path as the /call route runs it for these two methods: the host-resolved caller, the production handler table, one journal line per write
const journal = [];
async function call(callerWs, method, args) {
  const out = await answerForHuman({ callerWs, method, args }, { liveOf: sdk.sdkLiveAnswerables, handlers: apiHandlers });
  journal.push({ caller: callerWs, method, target: args[0], outcome: out.ok ? 'ok' : 'refused', ...(out.ok ? {} : { reason: out.error }) });
  return out;
}

const out = { mutant };
let error = null;
try {
  // ── 1. a permission request of A: B allows → A's tool runs; B denies → A gets the denial ──
  let want = turnEnds + 1;
  await sdk.sdkSend(A, 'PROMPT-PERM-1 run the tool.');
  await until(() => !!parkedPerm(), 'the first permission to park');
  const p1 = parkedPerm().requestId;
  await sleep(800);
  out.waitedBeforeAnswer = !ran('1') && toolResults().length === 0; // parked: nothing ran, nothing auto-denied
  out.allow = await call(B, 'agentSdkPermissionReply', [A, p1, 'allow']);
  await until(() => turnEnds >= want, 'turn 1 to end after B allowed');
  out.ran1 = ran('1');
  out.allowAgain = await call(B, 'agentSdkPermissionReply', [A, p1, 'allow']); // already answered: refused, never applied twice

  want = turnEnds + 1;
  await sdk.sdkSend(A, 'PROMPT-PERM-2 run the tool.');
  await until(() => !!parkedPerm(), 'the second permission to park');
  out.deny = await call(B, 'agentSdkPermissionReply', [A, parkedPerm().requestId, 'deny']);
  await until(() => turnEnds >= want, 'turn 2 to end after B denied');
  out.ran2 = ran('2');
  out.denyResult = lastToolResult(); // what the model received: the denial message

  // ── 2. an AskUserQuestion of A: B answers → A's turn continues with B's answer ──
  want = turnEnds + 1;
  await sdk.sdkSend(A, 'PROMPT-ASK-1 ask me which branch.');
  await until(() => !!parkedAsk(), 'the question to park');
  out.askWrongVerb = await call(B, 'agentSdkPermissionReply', [A, parkedAsk().requestId, 'allow']); // a question is not allowed / denied
  out.askStillParked = !!parkedAsk();
  out.answer = await call(B, 'agentSdkAnswerableReply', [A, parkedAsk().requestId, ['dev-1']]);
  await until(() => turnEnds >= want, 'turn 3 to end after B answered the question');
  out.askResult = lastToolResult();

  // ── 3. A answers its OWN request: refused, journaled, the request stays open ──
  want = turnEnds + 1;
  await sdk.sdkSend(A, 'PROMPT-PERM-3 run the tool.');
  await until(() => !!parkedPerm(), 'the third permission to park');
  const p3 = parkedPerm().requestId;
  out.selfPerm = await call(A, 'agentSdkPermissionReply', [A, p3, 'allow']);
  out.selfPermDeny = await call(A, 'agentSdkPermissionReply', [A, p3, 'deny']);
  await sleep(1500);
  out.selfPermStillParked = !!parkedPerm() && parkedPerm().requestId === p3 && !ran('3') && turnEnds < want;
  await call(B, 'agentSdkPermissionReply', [A, p3, 'deny']); // free the member for the question below
  await until(() => turnEnds >= want, 'turn 4 to end after B freed it');

  want = turnEnds + 1;
  await sdk.sdkSend(A, 'PROMPT-ASK-2 ask me again.');
  await until(() => !!parkedAsk(), 'the second question to park');
  const q2 = parkedAsk().requestId;
  out.selfAsk = await call(A, 'agentSdkAnswerableReply', [A, q2, ['main-2']]);
  await sleep(1200);
  out.selfAskStillParked = !!parkedAsk() && parkedAsk().requestId === q2 && turnEnds < want;
  await call(B, 'agentSdkAnswerableReply', [A, q2, ['main-2']]);
  await until(() => turnEnds >= want, 'turn 5 to end after B answered');
  out.journal = journal;
} catch (e) {
  error = String(e?.stack ?? e);
}

try {
  for (const id of [A, B]) {
    keeper.forbidKeeperLaunch(id);
    const tree = keeper.snapshotKeeperTree(id);
    await sdk.sdkStop?.(id).catch?.(() => {});
    await keeper.killKeeper(id, 'cli-answer-rig-teardown').catch(() => {});
    await keeper.killKeeperTree(id, tree, 'cli-answer-rig-teardown').catch(() => {});
  }
} catch (e) {
  error = error ?? `teardown: ${String(e?.stack ?? e)}`;
}
await api?.stop().catch(() => {});
if (error) out.error = error;
console.log(JSON.stringify({ cliAnswer: out }));
process.exit(0);
