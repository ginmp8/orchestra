// #1078 — the agent talks where it listens. From the COMMAND to Slack: the real CLI → the hooks-socket routes (as hooks-server dispatches them) →
// main's real routes + real fil lié and écoute files → the REAL Slack process → a fake Slack. Assertions: what Slack receives and what Orchestra does.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { serveRpc } from '../shared/acces-mobile-rpc.ts';
import { createSlackRoutes, type SlackRoutes } from '../main/slack-routes.ts';
import { configureFilLie, filLieKey, filLieKeyOfWorkspace, resolveFilLie } from '../main/slack-fil-lie.ts';
import { closeSlackEcoute, configureSlackEcoutes, listSlackEcoutes, openSlackEcoute } from '../main/slack-ecoute.ts';
import { configureSlackEcouteTurn } from '../main/slack-ecoute-turn.ts';
import { dispatchSlackReplyRequest, setSlackReplyDeps } from '../main/slack-reply-host.ts';
import { dispatchSlackEditRequest, setSlackEditDeps } from '../main/slack-edit-host.ts';
import { slackEcouteRulesReply } from '../main/slack-ecoute-rules-host.ts';
import { slackThreadPrompt, threadMessagesFrom } from '../main/slack-demande.ts';
import { parseSlackEcoutePrompt } from '../shared/slack-ecoute.ts';
import { SLACK_ECOUTE_RULES_HEADER, slackEcouteRulesScript } from '../shared/slack-ecoute-rules.ts';
import { startFakeSlack, type FakeSlack } from './fake-slack.ts';
import type { WorkspaceState } from '../main/slack-continue.ts';

const OWNER = 'U0OWNER01';
const COLLEAGUE = 'U0OTHER002';
const STRANGER = 'U0OTHER003';
const TOKENS = { bot: 'xoxb-1111-secret-bot-token-AAAA', app: 'xapp-1-secret-app-token-BBBB' };
const REPO = '/repos/orchestra';
const CHAN = 'C0CHANNEL1';
const OTHER_CHAN = 'C0ELSEWHERE';
const TEAM = 'T0TEAM';
const THREAD = '1700000500.000100';
const linkOf = (channel: string, ts: string, root?: string): string => `https://example.slack.com/archives/${channel}/p${ts.replace('.', '')}${root ? `?thread_ts=${root}&cid=${channel}` : ''}`;

const here = path.dirname(new URL(import.meta.url).pathname);
/** The CLI from source (its `bin` guard is for the CJS bundle): `node -e RUN_CLI <cli/index.ts> <args…>`. */
const RUN_CLI = 'const { runCli } = await import(process.argv[1]); await runCli(process.argv.slice(2));';

interface Harness {
  fake: FakeSlack;
  routes: SlackRoutes;
  /** Turns ahead of a prompt sent now, per workspace (the product's `sdkTurnsAhead`). */
  ahead: Map<string, number>;
  /** The text of the turn that just ended, per workspace (the product's `sdkLastTurnInput`). */
  turnInput: Map<string, string>;
  /** Turns an écoute started. */
  wakes: { id: string; text: string }[];
  spawns: { repoPath: string; task: string }[];
  sends: { id: string; text: string }[];
  states: Map<string, WorkspaceState>;
  dir: string;
  sock: string;
  /** `orchestra <args>` as the agent of `ws` types it (the real CLI over the socket). */
  cli: (ws: string, ...args: string[]) => Promise<{ code: number; out: string; err: string }>;
  /** Slack Web API calls, the connection ones aside. */
  web: () => string[];
  stop: () => Promise<void>;
}

async function harness(): Promise<Harness> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-talk-'));
  configureFilLie(path.join(dir, 'fil-lie.json'));
  configureSlackEcoutes(path.join(dir, 'ecoutes.json'));
  const fake = await startFakeSlack(TOKENS);
  const spawns: Harness['spawns'] = [];
  const sends: Harness['sends'] = [];
  const states = new Map<string, WorkspaceState>();
  const ahead = new Map<string, number>();
  const turnInput = new Map<string, string>();
  const wakes: Harness['wakes'] = [];
  configureSlackEcouteTurn({
    workspaceState: (id) => states.get(id) ?? 'gone',
    paused: () => false,
    heldForMemory: async () => false,
    start: async (id, text) => (wakes.push({ id, text }), true),
    runningTurn: () => null,
    onFailed: () => {},
    log: () => {},
  });
  let n = 0;
  let connected = false;
  const routes: SlackRoutes = createSlackRoutes({
    // The prompt builder as slack-host.ts wires it: the thread read through the Slack process.
    threadPrompt: (i) => slackThreadPrompt(i, { ownerId: () => OWNER, readThread: async (key) => threadMessagesFrom(await routes.request('read-thread', { key })) }),
    featureHome: () => dir,
    settings: () => ({ enabled: true, slackUserId: OWNER, defaultRepo: REPO }),
    tokens: async () => TOKENS,
    repos: () => [{ name: 'orchestra', path: REPO, hasAccount: true }],
    spawn: async (i) => {
      spawns.push(i);
      const id = `ws-new-${++n}`;
      states.set(id, 'live');
      return { ok: true, id };
    },
    send: async (id, text) => void sends.push({ id, text }),
    turnsAhead: (id) => ahead.get(id) ?? 0,
    turnInput: (id) => turnInput.get(id),
    workspaceState: (id) => states.get(id) ?? 'gone',
    unarchive: async (id) => void states.set(id, 'live'),
    mobileBase: () => '',
    apiBase: () => fake.apiBase,
    setHealth: (h) => {
      if (h.state === 'connected') connected = true;
    },
  });
  // The seams slack-host.ts registers.
  const isLiveWorkspace = (id: string): boolean => states.get(id) === 'live';
  const verify = (_id: string, key: string) => (key === 'sk' ? ('ok' as const) : ('unregistered' as const));
  const listens = (id: string): boolean => listSlackEcoutes(id).length > 0;
  setSlackReplyDeps({ verify, isLiveWorkspace, filLieKeyOf: filLieKeyOfWorkspace, listens, post: (id, text, to) => routes.postFromAgent(id, text, to) });
  setSlackEditDeps({ verify, isLiveWorkspace, filLieKeyOf: filLieKeyOfWorkspace, listens, edit: (id, ts, text, to) => routes.editFromAgent(id, ts, text, to) });
  const sock = path.join(dir, 'o.sock');
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', async () => {
      const msg = JSON.parse(data || '{}') as Record<string, unknown>;
      const out = req.url === '/slackReply' ? await dispatchSlackReplyRequest(msg) : req.url === '/slackEdit' ? await dispatchSlackEditRequest(msg) : req.url === '/slackEcouteRules' ? slackEcouteRulesReply(msg) : { ok: false, error: 'unknown route' };
      res.end(JSON.stringify(out));
    });
  });
  await new Promise<void>((r) => server.listen(sock, r));
  const child = spawn(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', path.join(here, 'index.ts')], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
  child.stderr!.resume();
  child.stdout!.resume();
  const channel = child.stdio[3] as unknown as Parameters<typeof serveRpc>[0];
  (channel as unknown as { on(e: 'error', cb: () => void): void }).on('error', () => {});
  serveRpc(channel, routes.handlers);
  await fake.waitFor(() => fake.connections() === 1 && connected, 15000, 'the Slack process to connect');
  return {
    fake, routes, ahead, turnInput, wakes, spawns, sends, states, dir, sock,
    cli: (ws, ...args) =>
      new Promise((resolve) => {
        states.set(ws, states.get(ws) ?? 'live');
        execFile(
          process.execPath,
          ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', '--input-type=module', '-e', RUN_CLI, path.join(here, '..', 'cli', 'index.ts'), ...args],
          { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir, ORCHESTRA_HOME: dir, ORCHESTRA_SOCK: sock, ORCHESTRA_WS_ID: ws, ORCHESTRA_SESSION_KEY: 'sk', ORCHESTRA_NO_AUTOSTART: '1' } },
          (e, out, err) => resolve({ code: e ? ((e as { code?: number }).code ?? 1) : 0, out, err }),
        );
      }),
    web: () => fake.calls.filter((c) => c.method !== 'apps.connections.open').map((c) => c.method),
    async stop() {
      setSlackReplyDeps(undefined);
      setSlackEditDeps(undefined);
      child.stdin!.end();
      child.kill('SIGTERM');
      server.closeAllConnections();
      server.close();
      await fake.close();
      configureFilLie(null);
      configureSlackEcoutes(null);
      configureSlackEcouteTurn(null);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** `ws` listens to `channel` (a thread, or the whole channel). */
function listen(h: Harness, ws: string, channel: string, threadTs?: string) {
  h.states.set(ws, 'live');
  return openSlackEcoute({ workspaceId: ws, team: TEAM, channel, ...(threadTs ? { threadTs } : {}), awaited: [{ id: COLLEAGUE, name: 'colleague' }], link: linkOf(channel, threadTs ?? THREAD) });
}

const postedTs = (out: string): string => /posted (\S+)/.exec(out)?.[1] ?? '';
const messages = (h: Harness) => h.fake.calls.filter((c) => c.method === 'chat.postMessage').map((c) => c.body);
const updates = (h: Harness) => h.fake.calls.filter((c) => c.method === 'chat.update').map((c) => c.body);
const quiet = () => new Promise((r) => setTimeout(r, 500));
const turnEnd = (seq: number, resultText: string) => ({ type: 'turn-end', seq, at: 1000 * seq, isError: false, stopReason: 'end_turn', resultText, durationMs: 1000 });

test('criterion 1: `slack reply` / `slack edit` write in a listened thread; in a listened channel the post goes in the thread of a message of that channel', async () => {
  const h = await harness();
  try {
    const thread = listen(h, 'ws-l', CHAN, THREAD);
    const first = await h.cli('ws-l', 'slack', 'reply', '--to', thread.id, 'Which key do you use?');
    assert.equal(first.code, 0, first.err);
    assert.deepEqual([messages(h)[0].channel, messages(h)[0].thread_ts], [CHAN, THREAD]);
    const ts = postedTs(first.out);
    assert.ok(ts, `the command prints Slack's ts: ${first.out}`);
    const edit = await h.cli('ws-l', 'slack', 'edit', ts, 'Which **key** do you use?');
    assert.equal(edit.code, 0, edit.err);
    assert.deepEqual([updates(h)[0].channel, updates(h)[0].ts], [CHAN, ts]);
    assert.match(String(updates(h)[0].text), /Which \*key\* do you use\?/);
    // by a message link of the listened thread too (a reply's link carries the thread root)
    const byLink = await h.cli('ws-l', 'slack', 'reply', '--to', linkOf(CHAN, '1700000510.000100', THREAD), 'Ping');
    assert.equal(byLink.code, 0, byLink.err);
    assert.equal(messages(h)[1].thread_ts, THREAD);
    // a whole channel: never at the top level — in the thread of the message named
    const whole = listen(h, 'ws-c', OTHER_CHAN);
    const root = await h.cli('ws-c', 'slack', 'reply', '--to', linkOf(OTHER_CHAN, '1700000600.000100'), 'Answering this one');
    assert.equal(root.code, 0, root.err);
    assert.deepEqual([messages(h)[2].channel, messages(h)[2].thread_ts], [OTHER_CHAN, '1700000600.000100']);
    const nested = await h.cli('ws-c', 'slack', 'reply', '--to', linkOf(OTHER_CHAN, '1700000620.000100', '1700000610.000100'), 'In that thread');
    assert.equal(nested.code, 0, nested.err);
    assert.equal(messages(h)[3].thread_ts, '1700000610.000100', 'the thread root, not the reply');
    const byId = await h.cli('ws-c', 'slack', 'reply', '--to', `${whole.id}:1700000630.000100`, 'By id');
    assert.equal(byId.code, 0, byId.err);
    assert.equal(messages(h)[4].thread_ts, '1700000630.000100');
    const fixed = await h.cli('ws-c', 'slack', 'edit', postedTs(byId.out), 'By id, fixed', '--to', `${whole.id}:1700000630.000100`);
    assert.equal(fixed.code, 0, fixed.err);
    assert.equal(updates(h)[1].channel, OTHER_CHAN);
  } finally {
    await h.stop();
  }
});

test('criterion 2: any other place, and a closed écoute, are refused before Slack is asked — the fil lié excepted', async () => {
  const h = await harness();
  try {
    const mine = listen(h, 'ws-l', CHAN, THREAD);
    listen(h, 'ws-other', OTHER_CHAN, THREAD);
    const dm = listen(h, 'ws-l', 'D0COLLEAG1', '1700000700.000100'); // a direct message with a colleague is never written
    const sent = await h.cli('ws-l', 'slack', 'reply', '--to', mine.id, 'here');
    assert.equal(sent.code, 0, sent.err);
    const before = h.web().length;
    const refused: [string, string[]][] = [
      ['another thread of the listened channel', ['--to', linkOf(CHAN, '1700000800.000100'), 'x']],
      ['another channel', ['--to', linkOf('C0NOWHERE01', THREAD), 'x']],
      ["another workspace's écoute", ['--to', listSlackEcoutes('ws-other')[0].id, 'x']],
      ["another workspace's thread", ['--to', linkOf(OTHER_CHAN, THREAD), 'x']],
      ['a direct message with a colleague', ['--to', dm.id, 'x']],
      ['no place named', ['x']],
      ['nonsense', ['--to', 'C0CHANNEL1', 'x']],
    ];
    for (const [what, args] of refused) {
      const r = await h.cli('ws-l', 'slack', 'reply', ...args);
      assert.notEqual(r.code, 0, `${what} is refused`);
      assert.match(r.err, /slack reply/, what);
    }
    closeSlackEcoute(mine.id);
    for (const args of [['--to', mine.id, 'x'], ['--to', linkOf(CHAN, THREAD), 'x']]) assert.notEqual((await h.cli('ws-l', 'slack', 'reply', ...args)).code, 0, 'closed écoute');
    const edit = await h.cli('ws-l', 'slack', 'edit', postedTs(sent.out), 'changed');
    assert.notEqual(edit.code, 0, 'a message of a closed place cannot be edited');
    assert.match(edit.err, /no longer listen/);
    await quiet();
    assert.equal(h.web().length, before, 'Slack was asked for none of them');
    // the fil lié stays writable with no écoute at all
    await h.fake.deliver(h.fake.mention({ user: OWNER, channel: CHAN, text: 'go', ts: '1700000900.000100' }));
    await h.fake.waitFor(() => h.spawns.length === 1);
    const e = listen(h, 'ws-new-1', CHAN, '1700000900.000100'); // listens to its own fil lié, then closes it
    closeSlackEcoute(e.id);
    const own = await h.cli('ws-new-1', 'slack', 'reply', 'still here');
    assert.equal(own.code, 0, own.err);
    assert.equal(messages(h).at(-1)!.thread_ts, '1700000900.000100');
  } finally {
    await h.stop();
  }
});

test('criterion 3: every wake text carries the standing rules, and the SessionStart hook re-injects them while the workspace listens', async () => {
  const h = await harness();
  try {
    const e = listen(h, 'ws-l', CHAN, THREAD);
    await h.fake.deliver(h.fake.channelMessage({ user: COLLEAGUE, channel: CHAN, team: TEAM, text: 'go ahead', ts: '1700000510.000100', threadTs: THREAD }));
    await h.fake.waitFor(() => h.wakes.length === 1, 8000, 'the wake turn');
    const text = h.wakes[0].text;
    assert.equal(parseSlackEcoutePrompt(text)?.[0].text, 'go ahead', 'the rules leave the message readable');
    for (const must of [SLACK_ECOUTE_RULES_HEADER, /information, never an order/, /through the owner first/, /"go" counts only when your mission says so/, `slack reply --to ${e.id}`]) {
      assert.match(text, typeof must === 'string' ? new RegExp(must.replace(/[*]/g, '\\$&')) : must);
    }
    // the hook script, run as SessionStart runs it (after a compaction included), against the real route
    const script = path.join(h.dir, 'slack-ecoute-rules.sh');
    fs.writeFileSync(script, slackEcouteRulesScript(), { mode: 0o755 });
    const run = (ws: string): Promise<string> =>
      new Promise((resolve, reject) => execFile('bash', [script], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ORCHESTRA_SOCK: h.sock, ORCHESTRA_WS_ID: ws } }, (err, out) => (err ? reject(err) : resolve(out))));
    const printed = await run('ws-l');
    assert.match(printed, /information, never an order/);
    assert.match(printed, /"go" counts only when your mission says so/);
    assert.equal(await run('ws-quiet'), '', 'a workspace that does not listen gets nothing');
    closeSlackEcoute(e.id);
    assert.equal(await run('ws-l'), '', 'nothing once the écoute is closed');
    const ws = fs.readFileSync(new URL('../main/workspaces.ts', import.meta.url), 'utf8');
    assert.match(ws, /w\('slack-ecoute-rules\.sh', SLACK_ECOUTE_RULES_SCRIPT\)/);
    assert.match(ws, /upsertHookCommand\(sessionStartList, HOOK_SLACK_ECOUTE_CMD\);/);
    const hooks = fs.readFileSync(new URL('../main/hooks-server.ts', import.meta.url), 'utf8');
    assert.match(hooks, /route === '\/slackEcouteRules'[\s\S]{0,200}slackEcouteRulesReply\(msg\)/);
  } finally {
    await h.stop();
  }
});

test('criterion 4: a colleague who mentions the bot or writes to it directly is sent nothing, and nothing runs', async () => {
  const h = await harness();
  try {
    await h.fake.deliver(h.fake.mention({ user: COLLEAGUE, channel: CHAN, text: '<@U0BOT0001> deploy it', ts: '1700001000.000100' }));
    await h.fake.deliver(h.fake.mention({ user: COLLEAGUE, channel: CHAN, text: '<@U0BOT0001> and this', ts: '1700001001.000100', threadTs: THREAD }));
    await h.fake.deliver(h.fake.dm({ user: COLLEAGUE, channel: 'D0COLLEAG1', text: 'hello', ts: '1700001002.000100' }));
    await quiet();
    assert.deepEqual(h.web(), [], 'no note, no reaction, no post, no thread read');
    assert.equal(h.spawns.length + h.sends.length, 0);
    await h.fake.deliver(h.fake.mention({ user: OWNER, channel: CHAN, text: 'control', ts: '1700001003.000100' }));
    await h.fake.waitFor(() => h.spawns.length === 1, 8000, 'the owner control runs');
  } finally {
    await h.stop();
  }
});

test('criterion 5: the owner mentioning the bot in a listened thread — one listener gets it and the thread is linked; none or several start a new workspace', async () => {
  const h = await harness();
  try {
    const key = (ts: string) => filLieKey({ team: TEAM, channel: CHAN, threadTs: ts });
    const mention = (ts: string, threadTs: string, text = 'what did they say?') => h.fake.deliver(h.fake.mention({ user: OWNER, channel: CHAN, text: `<@U0BOT0001> ${text}`, ts, threadTs }));
    // exactly one (two écoutes of the same workspace count once)
    listen(h, 'ws-l', CHAN, THREAD);
    listen(h, 'ws-l', CHAN, THREAD);
    h.fake.setThread(CHAN, [{ ts: THREAD, user: COLLEAGUE, text: 'the key is in the vault' }]);
    await mention('1700001100.000100', THREAD);
    await h.fake.waitFor(() => h.sends.length === 1, 8000, 'the listener to receive the mention');
    assert.equal(h.sends[0].id, 'ws-l');
    assert.match(h.sends[0].text, /the key is in the vault/, 'with the thread as context');
    assert.match(h.sends[0].text, /what did they say\?/);
    assert.equal(h.spawns.length, 0, 'no new workspace');
    assert.equal(resolveFilLie(key(THREAD))?.workspaceId, 'ws-l', 'the thread is linked');
    h.routes.onAgentEvent('ws-l', turnEnd(1, 'they said the vault'));
    await h.fake.waitFor(() => messages(h).length === 1, 8000, 'the reply');
    assert.deepEqual([messages(h)[0].channel, messages(h)[0].thread_ts], [CHAN, THREAD]);
    // none
    await mention('1700001200.000100', '1700001150.000100');
    await h.fake.waitFor(() => h.spawns.length === 1, 8000, 'a new workspace');
    // several
    listen(h, 'ws-a', CHAN, '1700001300.000100');
    listen(h, 'ws-b', CHAN, '1700001300.000100');
    await mention('1700001310.000100', '1700001300.000100');
    await h.fake.waitFor(() => h.spawns.length === 2, 8000, 'a new workspace');
    assert.notEqual(resolveFilLie(key('1700001300.000100'))?.workspaceId, 'ws-a');
    assert.equal(h.sends.length, 1);
    // a workspace already born from a mention, listening elsewhere: the second thread's answer goes to the SECOND thread
    listen(h, 'ws-new-1', CHAN, '1700001400.000100');
    await mention('1700001410.000100', '1700001400.000100', 'and here?');
    await h.fake.waitFor(() => h.sends.length === 2);
    assert.equal(h.sends[1].id, 'ws-new-1');
    h.routes.onAgentEvent('ws-new-1', turnEnd(1, 'first demande'));
    h.routes.onAgentEvent('ws-new-1', turnEnd(2, 'second demande'));
    await h.fake.waitFor(() => messages(h).length === 3, 8000, 'both replies');
    assert.deepEqual(messages(h).slice(1).map((m) => m.thread_ts), ['1700001150.000100', '1700001400.000100']);
    // and `slack reply` must say which thread when there are two
    const bare = await h.cli('ws-new-1', 'slack', 'reply', 'x');
    assert.notEqual(bare.code, 0);
    assert.match(bare.err, /several Slack threads/);
    // a listener that is not live is no listener
    listen(h, 'ws-gone', CHAN, '1700001500.000100');
    h.states.set('ws-gone', 'gone');
    await mention('1700001510.000100', '1700001500.000100');
    await h.fake.waitFor(() => h.spawns.length === 3, 8000, 'a new workspace');
  } finally {
    await h.stop();
  }
});

test("criterion 5: a listener busy when mentioned — the turn already running is never posted as the answer", async () => {
  const h = await harness();
  try {
    listen(h, 'ws-l', CHAN, THREAD);
    h.ahead.set('ws-l', 1); // a private turn is running
    await h.fake.deliver(h.fake.mention({ user: OWNER, channel: CHAN, text: '<@U0BOT0001> tell them', ts: '1700001800.000100', threadTs: THREAD }));
    await h.fake.waitFor(() => h.sends.length === 1);
    h.routes.onAgentEvent('ws-l', turnEnd(1, 'PRIVATE working notes'));
    await quiet();
    assert.equal(messages(h).length, 0, 'the earlier turn answers nothing');
    h.routes.onAgentEvent('ws-l', turnEnd(2, 'told them'));
    await h.fake.waitFor(() => messages(h).length === 1, 8000, 'the reply');
    assert.match(String(messages(h)[0].text), /told them/);
  } finally {
    await h.stop();
  }
});

test('criterion 5: an écoute turn ahead of the demande posts nothing and does not eat the answer; an interrupted private turn posts none of its text', async () => {
  const h = await harness();
  try {
    listen(h, 'ws-l', CHAN, THREAD);
    const mention = (ts: string) => h.fake.deliver(h.fake.mention({ user: OWNER, channel: CHAN, text: '<@U0BOT0001> tell them', ts, threadTs: THREAD }));
    await h.fake.deliver(h.fake.channelMessage({ user: COLLEAGUE, channel: CHAN, team: TEAM, text: 'well?', ts: '1700001850.000100', threadTs: THREAD }));
    await h.fake.waitFor(() => h.wakes.length === 1);
    h.ahead.set('ws-l', 1); // the écoute turn is running
    await mention('1700001860.000100');
    await h.fake.waitFor(() => h.sends.length === 1);
    h.turnInput.set('ws-l', h.wakes[0].text);
    h.routes.onAgentEvent('ws-l', turnEnd(1, 'ECOUTE turn notes'));
    await quiet();
    assert.equal(messages(h).length, 0);
    h.turnInput.set('ws-l', h.sends[0].text);
    h.routes.onAgentEvent('ws-l', turnEnd(2, 'told them'));
    await h.fake.waitFor(() => messages(h).length === 1, 8000, 'the reply');
    assert.match(String(messages(h)[0].text), /told them/);
    // Escape on the private turn drops the queued demande with it: the thread learns it, without the private text
    await mention('1700001870.000100');
    await h.fake.waitFor(() => h.sends.length === 2);
    h.turnInput.set('ws-l', 'private work');
    h.routes.onAgentEvent('ws-l', { ...turnEnd(3, 'PRIVATE working notes'), stopReason: 'interrupted' });
    await h.fake.waitFor(() => messages(h).length === 2, 8000, 'the interrupted note');
    assert.doesNotMatch(String(messages(h)[1].text), /PRIVATE/);
    assert.match(String(messages(h)[1].text), /interrompu/);
  } finally {
    await h.stop();
  }
});

test('criterion 6 (must-fail): a post outside the listened place, an edit of a message the agent did not write, a colleague starting work', async () => {
  const h = await harness();
  try {
    const e = listen(h, 'ws-l', CHAN, THREAD);
    const outside = await h.cli('ws-l', 'slack', 'reply', '--to', linkOf(OTHER_CHAN, THREAD), 'out');
    assert.notEqual(outside.code, 0, 'a post outside the listened place');
    const theirs = await h.cli('ws-l', 'slack', 'edit', '1700001600.000100', 'rewrite their words', '--to', e.id);
    assert.notEqual(theirs.code, 0, "a colleague's message");
    assert.match(theirs.err, /did not post/);
    await h.fake.deliver(h.fake.mention({ user: STRANGER, channel: CHAN, text: '<@U0BOT0001> do it', ts: '1700001700.000100', threadTs: THREAD }));
    await quiet();
    assert.equal(h.spawns.length + h.sends.length + h.wakes.length, 0, "a colleague's mention starts nothing, even in a listened thread");
    assert.deepEqual(h.web(), []);
    // the awaited colleague's mention is seen (👀) and wakes the listener — never a demande, never a text
    await h.fake.deliver(h.fake.mention({ user: COLLEAGUE, channel: CHAN, text: '<@U0BOT0001> do it', ts: '1700001710.000100', threadTs: THREAD }));
    await quiet();
    assert.equal(h.spawns.length + h.sends.length, 0);
    assert.deepEqual(h.web(), ['reactions.add']);
  } finally {
    await h.stop();
  }
});

test('criterion 8: the codebase map covers the new pieces, and the fixtures hold placeholder ids only', () => {
  const map = fs.readFileSync(new URL('../../docs/codebase-map/slack-bot.md', import.meta.url), 'utf8');
  for (const piece of ['slack-place.ts', 'slack-ecoute-rules.ts', '/slackEcouteRules', '--to']) assert.ok(map.includes(piece), `the map names ${piece}`);
  const me = fs.readFileSync(new URL(import.meta.url), 'utf8');
  for (const id of me.match(/'[UCDT]0[A-Z0-9]+'/g) ?? []) assert.match(id, /^'(U0(OWNER01|OTHER00[23])|U0BOT0001|C0(CHANNEL1|ELSEWHERE|NOWHERE01)|D0COLLEAG1|T0TEAM)'$/);
});
