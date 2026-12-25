// #1139 — WHEN a wait is sent to the owner. The whole flow, wired as the product wires it: the REAL CLI (`orchestra slack open`, `orchestra settings set`)
// → the REAL hooks socket → the REAL host (api-handlers, the daemon's focus, `startSlackBotHost`) → the REAL Slack process against a FAKE Slack → the
// REAL session queue and `canUseTool` bridge, where only the SDK's `query` is replaced and the clock of the send rule is moved.
// Run by slack-wait-send-criteria.test.ts under scripts/.r2-register.mjs. All names, ids and messages are invented (public repo).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-send-'));
for (const k of Object.keys(process.env)) if (k.startsWith('ORCHESTRA_')) delete process.env[k];
process.env.ORCHESTRA_HOME = path.join(root, '.orchestra');
process.env.HOME = root;
process.env.XDG_RUNTIME_DIR = root; // the hooks socket stays in the scratch dir
process.env.DOCKER_HOST = 'unix:///nonexistent-docker.sock';
fs.mkdirSync(process.env.ORCHESTRA_HOME, { recursive: true });

const { startFakeSlack } = await import('../slack-bot/fake-slack.ts');
const TOKENS = { bot: 'xoxb-1111-fake-bot-token-AAAA', app: 'xapp-1-fake-app-token-BBBB' };
const fake = await startFakeSlack(TOKENS);
process.env.ORCHESTRA_SLACK_API_BASE = fake.apiBase;

const { initPlatform } = await import('./platform/index.ts');
const focus = await import('./hostd-focus.ts'); // the daemon's « seen »: what the attached app says
initPlatform({
  kind: 'headless-wait-send-test', broadcast: () => {}, broadcastPtyData: () => true, canBroadcast: () => false, isFocused: () => focus.hostdFocusPlatform.isFocused(), notify: () => {},
  openExternal: () => {}, showItemInFolder: () => {}, openPath: () => {}, openAccountLoginUrl: () => {}, closeAccountLogin: () => {},
  getUserDataDir: () => root, getLogsDir: () => `${root}/logs`, getAppVersion: () => '0.0.0-test', getAppMetrics: () => [],
  isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8'), decryptString: (b: Buffer) => b.toString('utf8'),
} as never);
const { store } = await import('./store.ts');
await (store as unknown as { load?: () => Promise<void> }).load?.();
const sdk = await import('./agent-sdk.ts');
const { apiHandlers } = await import('./api-handlers.ts'); // wires the daemon's focus to the open workspace, as at boot
const host = await import('./slack-host.ts');
const hooks = await import('./hooks-server.ts');
const { setSlackToken } = await import('./secrets.ts');
const { registerSessionKey } = await import('./session-identity-host.ts');
const { recordFilLie, filLieKey } = await import('./slack-fil-lie.ts');
const { normalizeSlackBotSettings } = await import('../shared/slack-bot.ts');

const OWNER = 'U0OWNER01';
const ALICE = 'U0ALICE01';
/** The direct message of the owner and the bot, as Slack names it. */
const DM = 'D0OWNER01';
const CHAN = 'C0CHANNEL1';
const TEAM = 'T0TEAM';

// ---------- the fake SDK: the CLI side of a session ----------

interface Turn { ws: string; text: string }
const turns: Turn[] = [];
/** Workspaces whose turns stay running until `finish(ws)`. */
const holding = new Set<string>();
const running = new Map<string, () => void>();
const cwdToWs = new Map<string, string>();
type CanUseTool = (name: string, input: Record<string, unknown>, o: { toolUseID: string; requestId: string; signal: AbortSignal }) => Promise<{ behavior: string; updatedInput?: Record<string, unknown> }>;
const canUseTools = new Map<string, CanUseTool>();

sdk.__setQueryFactoryForTests((({ prompt, options }: { prompt: AsyncIterable<{ message?: { content?: unknown } }>; options?: { cwd?: string; canUseTool?: CanUseTool } }) => {
  const ws = cwdToWs.get(options?.cwd ?? '') ?? '?';
  if (options?.canUseTool) canUseTools.set(ws, options.canUseTool);
  const out: unknown[] = [];
  let notify: (() => void) | null = null;
  const push = (m: unknown): void => { out.push(m); notify?.(); notify = null; };
  let closed = false;
  const result = (): void => push({ type: 'result', subtype: 'success', session_id: `s-${ws}`, is_error: false, num_turns: 1, duration_ms: 1, total_cost_usd: 0, result: `done for ${ws}` });
  push({ type: 'system', subtype: 'init', session_id: `s-${ws}`, tools: [], slash_commands: [] });
  void (async () => {
    for await (const m of prompt) {
      const content = m.message?.content;
      turns.push({ ws, text: typeof content === 'string' ? content : JSON.stringify(content) });
      if (holding.has(ws)) running.set(ws, result);
      else setTimeout(result, 20);
    }
  })().catch(() => {});
  return {
    async *[Symbol.asyncIterator]() {
      while (!closed) {
        while (out.length) yield out.shift();
        await new Promise<void>((r) => { notify = r; });
      }
    },
    close: () => { closed = true; notify?.(); },
    interrupt: async () => {},
    request: async () => ({ subtype: 'success' }),
    setModel: async () => {}, setPermissionMode: async () => {}, applyFlagSettings: async () => {},
    mcpServerStatus: async () => [], supportedCommands: async () => [], supportedModels: async () => [],
    getContextUsage: async () => { await new Promise(() => {}); },
  };
}) as never);

const finish = (ws: string): void => { const r = running.get(ws); running.delete(ws); r?.(); };
const turnsOf = (ws: string): Turn[] => turns.filter((t) => t.ws === ws);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async (pred: () => boolean, what: string, ms = 15_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
};

// ---------- the world ----------

interface Ws { id: string; key: string; name: string }
let n = 0;
/** A live workspace with a session key and a running session, as a spawned agent working on a turn has one. */
async function workspace(name: string): Promise<Ws> {
  const id = `ws-q-${++n}`;
  const dir = path.join(root, 'trees', id);
  fs.mkdirSync(dir, { recursive: true });
  cwdToWs.set(dir, id);
  await store.upsertWorkspace({ id, name: id, branch: id, spaceName: name, kind: 'scratch', repoPath: '', worktreePath: dir, status: 'idle', createdAt: Date.now(), hasInput: false } as never);
  const key = `key-${id}`;
  registerSessionKey(id, key);
  holding.add(id);
  await sdk.sdkSend(id, 'start working', undefined, undefined, undefined, false, false, 'human');
  await until(() => canUseTools.has(id), `the session of ${id}`);
  return { id, key, name };
}

const cli = (ws: Ws, argv: string[]): Promise<{ code: number; out: string; err: string }> =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', '--input-type=module', '-e', "const { runCli } = await import('./src/cli/index.ts'); await runCli(process.argv.slice(1));", '--', ...argv], {
      cwd: ROOT,
      env: { PATH: process.env.PATH, HOME: root, ORCHESTRA_HOME: process.env.ORCHESTRA_HOME, XDG_RUNTIME_DIR: root, ORCHESTRA_SOCK: hooks.getHookSocketPath()!, ORCHESTRA_WS_ID: ws.id, ORCHESTRA_SESSION_KEY: ws.key, ORCHESTRA_NO_AUTOSTART: '1' },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code: code ?? -1, out, err }));
  });

let threadN = 0;
const thread = (): { ts: string; link: string } => {
  const base = 1_700_000_000 + ++threadN * 1000;
  return { ts: `${base}.000100`, link: `https://team.slack.com/archives/${CHAN}/p${base}000100` };
};
/** Makes `ws` listen to a fresh thread of the channel, through the real command. */
async function listen(ws: Ws): Promise<{ ts: string; link: string }> {
  const t = thread();
  const r = await cli(ws, ['slack', 'open', t.link, '--await', ALICE]);
  assert.equal(r.code, 0, r.err || r.out);
  return t;
}

let msgN = 0;
const nextTs = (): string => `1900000${String(++msgN).padStart(3, '0')}.000100`;

// ---------- the question ----------

const QUESTION = 'Which branch?';
const input = (question: string = QUESTION): Record<string, unknown> => ({ questions: [{ question, header: 'Branch', options: [{ label: 'main', description: 'the trunk' }, { label: 'dev' }] }] });
let reqN = 0;
/** The CLI asks: the call stays parked until someone answers, as in a real session. */
function ask(ws: Ws, question: string = QUESTION): { requestId: string; answered: () => Record<string, string> | undefined } {
  const requestId = `req-${++reqN}`;
  let answers: Record<string, string> | undefined;
  void canUseTools.get(ws.id)!('AskUserQuestion', input(question), { toolUseID: `tu-${reqN}`, requestId, signal: new AbortController().signal }).then((r) => {
    answers = r.updatedInput?.answers as Record<string, string> | undefined;
  });
  return { requestId, answered: () => answers };
}
const parked = (ws: Ws): number => (sdk.sdkLiveAnswerables(ws.id) ?? []).length;
const updates = (): { ts: unknown; text: string }[] => fake.calls.filter((c) => c.method === 'chat.update').map((c) => ({ ts: c.body.ts, text: String(c.body.text) }));
/** The question posted for `name`, once Slack has it. */
async function questionOf(name: string, nth = 1): Promise<{ channel: string; thread_ts?: string; text: string; ts: string }> {
  const mine = (): ReturnType<typeof fake.posts> => fake.posts().filter((p) => p.text.startsWith(`*${name}* — `));
  await until(() => mine().length >= nth, `the question of ${name}`);
  return mine()[nth - 1];
}
/** The owner writes in a thread of their direct message with the bot. */
const ownerReplies = (root: { ts: string }, text: string, user = OWNER): Promise<void> => fake.deliver(fake.dm({ user, channel: DM, text, ts: nextTs(), threadTs: root.ts }));

/** A human's shell: no workspace identity. */
const HUMAN = { id: '', key: '', name: 'human' };
const setByCli = async (key: string, value: string): Promise<void> => {
  const r = await cli(HUMAN, ['settings', 'set', key, value]);
  assert.equal(r.code, 0, r.err || r.out);
};

const connected = (): Promise<void> => until(() => fake.connections() === 1 && host.slackBotView().health.state === 'connected', 'the Slack process to connect', 25_000);

// ---------- the clock of the send rule, and what the human has in front of him ----------

let offset = 0;
const now = (): number => Date.now() + offset;
/** Moves the clock FORWARD to the next local h:m. */
const clockTo = (h: number, m = 0): void => {
  const d = new Date(now());
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= now()) d.setDate(d.getDate() + 1);
  offset = d.getTime() - Date.now();
};
const advance = (minutes: number): void => void (offset += minutes * 60_000);
/** The attached app, its window focused on `ws` (the two calls the app makes). */
const look = async (ws: Ws): Promise<void> => {
  focus.setFocus(true);
  await apiHandlers.setActiveWorkspace(ws.id);
};
/** He goes to another screen. */
const leave = async (): Promise<void> => void (await apiHandlers.setActiveWorkspace(null));

/** Long enough for a message that is due to have left (the sender looks every 100 ms; a workspace just left is held 2 s). */
const quiet = (): Promise<void> => sleep(2_800);
const mine = (ws: Ws): ReturnType<typeof fake.posts> => fake.posts().filter((p) => p.text.startsWith(`*${ws.name}* — `));
const sentOnce = async (ws: Ws): Promise<void> => {
  await until(() => mine(ws).length >= 1, `the message of ${ws.name}`);
  await quiet();
  assert.equal(mine(ws).length, 1, `one message for one wait of ${ws.name}`);
};
/** The human answers in Orchestra: the wait is over, and no later move of the clock may post it. */
const answerHere = (ws: Ws, requestId: string): void => void assert.equal(sdk.sdkAnswerAskUserQuestion(ws.id, requestId, { [QUESTION]: ['dev'] }).ok, true);
async function listening(name: string): Promise<Ws> {
  const ws = await workspace(name);
  await listen(ws);
  return ws;
}

before(async () => {
  clockTo(12);
  host.setWaitSendClockForTest(now, { tickMs: 100, startupGraceMs: 0 });
  // Delay and quiet hours are left at their defaults: 0 minute, 22:00 to 08:00.
  await store.setSlackBotSettings(normalizeSlackBotSettings({ enabled: true, slackUserId: OWNER, defaultRepo: '' }));
  await setSlackToken('bot', TOKENS.bot);
  await setSlackToken('app', TOKENS.app);
  fake.setUsers([{ id: OWNER, name: 'olive' }, { id: ALICE, name: 'alice.martin', profile: { display_name: 'Alice' } }]);
  fake.setIms([{ id: DM, user: OWNER }]);
  await hooks.startHooksServer();
  focus.attachFocusClient();
  focus.notificationsReady(); // as the app does once it has said its focus
  host.setSlackBotScriptForTest(path.join(ROOT, 'src/slack-bot/index.ts'), ['--experimental-strip-types', '--disable-warning=ExperimentalWarning']);
  host.startSlackBotHost();
  await connected();
});

after(async () => {
  host.stopSlackBotHost();
  hooks.stopHooksServer();
  await fake.close().catch(() => {});
  fs.rmSync(root, { recursive: true, force: true });
});

test('1. a wait that opens while its workspace is seen posts nothing; leaving it unanswered posts it; answering first posts nothing', async () => {
  clockTo(12);
  const left = await listening('Seen then left');
  await look(left);
  const q = ask(left);
  await quiet();
  assert.equal(mine(left).length, 0, 'nothing for a workspace in front of him');
  await leave();
  await sentOnce(left);
  answerHere(left, q.requestId);

  const answered = await listening('Seen then answered');
  await look(answered);
  const a = ask(answered);
  await quiet();
  answerHere(answered, a.requestId);
  await leave();
  await quiet();
  assert.equal(mine(answered).length, 0, 'answered before he left: nothing');
});

test('2. with a delay, an answer within it means no message; the delay runs from the opening, or from leaving the workspace', async () => {
  clockTo(12);
  await setByCli('slack.wait-delay-min', '10');
  const quick = await listening('Answered in time');
  const q = ask(quick);
  await sleep(300);
  advance(5);
  await quiet();
  assert.equal(mine(quick).length, 0);
  answerHere(quick, q.requestId);
  advance(30);
  await quiet();
  assert.equal(mine(quick).length, 0, 'answered within the delay: nothing, ever');

  const slow = await listening('From the opening');
  const s = ask(slow);
  await sleep(300);
  advance(9);
  await quiet();
  assert.equal(mine(slow).length, 0, '9 of 10 minutes');
  advance(1);
  await sentOnce(slow);
  answerHere(slow, s.requestId);

  const watched = await listening('From leaving');
  await look(watched);
  const w = ask(watched);
  await sleep(300);
  advance(30);
  await quiet();
  await leave();
  advance(9);
  await quiet();
  assert.equal(mine(watched).length, 0, '9 minutes after he left, 39 after the opening');
  advance(1);
  await sentOnce(watched);
  answerHere(watched, w.requestId);
  await setByCli('slack.wait-delay-min', '0');
});

test('3. during quiet hours nothing is posted; at their end each wait still open gets one message in its own thread, oldest first, no recap', async () => {
  clockTo(23);
  const first = await listening('Night first');
  const f = ask(first);
  await sleep(300);
  advance(5);
  const gone = await listening('Night answered');
  const g = ask(gone);
  await sleep(300);
  advance(5);
  const second = await listening('Night second');
  const s = ask(second);
  await quiet();
  const before = fake.posts().length;
  answerHere(gone, g.requestId);
  assert.equal(mine(first).length + mine(second).length, 0, 'nothing at night');
  clockTo(8);
  await until(() => mine(second).length >= 1, 'the messages of the morning');
  await quiet();
  const sent = fake.posts().slice(before);
  assert.deepEqual(sent.map((p) => p.text.slice(0, p.text.indexOf(' — '))), [`*${first.name}*`, `*${second.name}*`], 'one each, oldest first, nothing else: no recap');
  assert.deepEqual(sent.map((p) => p.thread_ts), [undefined, undefined], 'each is the root of its own thread');
  answerHere(first, f.requestId);
  answerHere(second, s.requestId);
});

test('4. quiet hours that cross midnight, and a computer that slept through their end', async () => {
  clockTo(23, 30);
  const ws = await listening('Across midnight');
  const q = ask(ws);
  await quiet();
  clockTo(1);
  await quiet();
  assert.equal(mine(ws).length, 0, 'still quiet after midnight');
  clockTo(9, 47); // the lid stayed closed past 08:00: no tick saw the end
  await sentOnce(ws);
  answerHere(ws, q.requestId);
});

test('5. a permission request follows the same rule', async () => {
  clockTo(23);
  const ws = await listening('Permission at night');
  await sdk.sdkSetPermissionMode(ws.id, 'default'); // in bypass a tool is allowed without asking
  let decision = '';
  void canUseTools.get(ws.id)!('Bash', { command: 'true' }, { toolUseID: 'tu-perm', requestId: 'req-perm', signal: new AbortController().signal }).then((r) => (decision = r.behavior));
  await quiet();
  assert.equal(mine(ws).length, 0, 'nothing in quiet hours');
  await look(ws);
  clockTo(8);
  await quiet();
  assert.equal(mine(ws).length, 0, 'nothing while he looks at it');
  await leave();
  await sentOnce(ws);
  await ownerReplies(mine(ws)[0] as { ts: string }, 'oui');
  await until(() => decision === 'allow', 'the permission given from its thread');
});

test('6. a question of a listening agent follows the rule, and its thread answer reaches it; an agent started from Slack asks in its thread at once', async () => {
  clockTo(23);
  const born = await workspace('Born from Slack');
  const rootTs = thread();
  recordFilLie(filLieKey({ team: TEAM, channel: CHAN, threadTs: rootTs.ts }), born.id);
  await look(born);
  const posted = fake.posts().length;
  const b = ask(born);
  await until(() => fake.posts().length > posted, 'the question in its thread, at night, with the workspace seen');
  assert.deepEqual(fake.posts().slice(posted).map((p) => [p.channel, p.thread_ts]), [[CHAN, rootTs.ts]]);
  answerHere(born, b.requestId);
  await leave();

  const ws = await listening('Listening at night');
  const q = ask(ws);
  await quiet();
  assert.equal(mine(ws).length, 0, 'the listening agent waits for the morning');
  clockTo(8);
  await sentOnce(ws);
  await ownerReplies(mine(ws)[0] as { ts: string }, '2');
  await until(() => !!q.answered(), 'the answer at the agent');
  assert.deepEqual(q.answered(), { [QUESTION]: 'dev' });
});

test('7. the delay and the quiet hours are settings in the CLI and the app, with their defaults', async () => {
  clockTo(12);
  const view = (await apiHandlers.slackBot()).settings;
  assert.deepEqual([view.waitDelayMin, view.quietStart, view.quietEnd], [0, '22:00', '08:00']);
  for (const [key, value] of [['slack.wait-delay-min', '1441'], ['slack.quiet-start', '25:00']]) {
    const refused = await cli(HUMAN, ['settings', 'set', key, value]);
    assert.notEqual(refused.code, 0, `${key} ${value} is refused: ${refused.out}`);
  }
  await setByCli('slack.quiet-start', '11:00');
  await setByCli('slack.quiet-end', '13:00');
  const ws = await listening('Quiet at noon');
  const q = ask(ws);
  await quiet();
  assert.equal(mine(ws).length, 0, 'the new quiet hours hold at noon');
  // The app's Settings writes through the same host method: none any more, and what was held goes.
  assert.equal((await apiHandlers.setSlackBot({ quietStart: '00:00', quietEnd: '00:00' })).ok, true);
  await sentOnce(ws);
  answerHere(ws, q.requestId);
  await apiHandlers.setSlackBot({ quietStart: '22:00', quietEnd: '08:00' });
});

test('8. must fail: a message for a workspace the human is looking at, two messages for one wait, a message at 03:00', async () => {
  clockTo(12);
  const ws = await listening('Three refusals');
  await look(ws);
  const q = ask(ws);
  advance(60);
  await quiet();
  assert.equal(mine(ws).length, 0, 'looked at for an hour: nothing');
  clockTo(3);
  await leave();
  await quiet();
  assert.equal(mine(ws).length, 0, 'nothing at 03:00');
  clockTo(8);
  await sentOnce(ws);
  answerHere(ws, q.requestId);

  // A post Slack refuses is tried again, but the new try follows the rule too: here he opens the workspace in between.
  const refused = await listening('Refused then watched');
  fake.failNext('chat.postMessage', 'internal_error');
  const r = ask(refused);
  await until(() => mine(refused).length === 1, 'the refused try');
  await look(refused);
  await quiet();
  assert.equal(mine(refused).length, 1, 'no second try while he looks at it');
  await leave();
  await until(() => mine(refused).length === 2, 'the try that goes through');
  await quiet();
  assert.equal(mine(refused).length, 2);
  answerHere(refused, r.requestId);

  // An app that attached and has not said yet what is in front of the human: nothing leaves until it has.
  focus.detachFocusClient();
  focus.attachFocusClient();
  const reattached = await listening('App reattaching');
  const s = ask(reattached);
  await quiet();
  assert.equal(mine(reattached).length, 0);
  await look(reattached);
  focus.notificationsReady();
  await quiet();
  assert.equal(mine(reattached).length, 0, 'it was in front of him');
  await leave();
  await sentOnce(reattached);
  answerHere(reattached, s.requestId);

  const later = await listening('Offered again');
  const l = ask(later);
  await sentOnce(later);
  // The connection drops and comes back (the parked question is offered again), and he opens and leaves the workspace again.
  await apiHandlers.setSlackBot({ enabled: false });
  await until(() => fake.connections() === 0, 'the Slack process to stop');
  await apiHandlers.setSlackBot({ enabled: true });
  await connected();
  await look(later);
  await leave();
  advance(120);
  await quiet();
  assert.equal(mine(later).length, 1, 'still one message');
  answerHere(later, l.requestId);
});
