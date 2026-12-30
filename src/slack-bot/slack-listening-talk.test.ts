// #1078 — the agent talks where it listens. From the COMMAND to Slack: the real CLI → the hooks-socket routes (as hooks-server dispatches them) →
// main's real routes + real fil lié and écoute files → the REAL Slack process → a fake Slack. Assertions: what Slack receives and what Orchestra does.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { serveRpc } from '../shared/acces-mobile-rpc.ts';
import { createSlackRoutes, type SlackRoutes } from '../main/slack-routes.ts';
import { configureLinkedThread, linkedThreadKey, linkedThreadKeyOfWorkspace, resolveLinkedThread, setStoredAgentPosts } from '../main/slack-linked-thread.ts';
import { closeSlackListening, configureSlackListenings, listSlackListenings, openSlackListening } from '../main/slack-listening.ts';
import { configureSlackListeningTurn } from '../main/slack-listening-turn.ts';
import { dispatchSlackReplyRequest, setSlackReplyDeps } from '../main/slack-reply-host.ts';
import { dispatchSlackEditRequest, setSlackEditDeps } from '../main/slack-edit-host.ts';
import { slackListeningRulesReply } from '../main/slack-listening-rules-host.ts';
import { slackThreadPrompt, threadMessagesFrom } from '../main/slack-request.ts';
import { parseSlackListeningPrompt } from '../shared/slack-listening.ts';
import { SLACK_LISTENING_RULES_HEADER, slackListeningRulesScript } from '../shared/slack-listening-rules.ts';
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
  /** Workspaces whose turn about to end was started by the CLI itself (the product's `sdkCliTurn`). */
  cliTurns: Set<string>;
  /** Texts still queued, per workspace (the product's `sdkQueuedTexts`). */
  queued: Map<string, string[]>;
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
  configureLinkedThread(path.join(dir, 'fil-lie.json'));
  configureSlackListenings(path.join(dir, 'ecoutes.json'));
  const fake = await startFakeSlack(TOKENS);
  const spawns: Harness['spawns'] = [];
  const sends: Harness['sends'] = [];
  const states = new Map<string, WorkspaceState>();
  const cliTurns = new Set<string>();
  const queued = new Map<string, string[]>();
  const turnInput = new Map<string, string>();
  const wakes: Harness['wakes'] = [];
  configureSlackListeningTurn({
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
    cliTurn: (id) => cliTurns.has(id),
    queuedInputs: (id) => queued.get(id) ?? [],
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
  const listens = (id: string): boolean => listSlackListenings(id).length > 0;
  setSlackReplyDeps({ verify, isLiveWorkspace, linkedThreadKeyOf: linkedThreadKeyOfWorkspace, listens, post: (id, text, to) => routes.postFromAgent(id, text, to) });
  setSlackEditDeps({ verify, isLiveWorkspace, linkedThreadKeyOf: linkedThreadKeyOfWorkspace, listens, edit: (id, ts, text, to) => routes.editFromAgent(id, ts, text, to) });
  const sock = path.join(dir, 'o.sock');
  const server = http.createServer((req, res) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', async () => {
      const msg = JSON.parse(data || '{}') as Record<string, unknown>;
      const out = req.url === '/slackReply' ? await dispatchSlackReplyRequest(msg) : req.url === '/slackEdit' ? await dispatchSlackEditRequest(msg) : req.url === '/slackListeningRules' ? slackListeningRulesReply(msg) : { ok: false, error: 'unknown route' };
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
    fake, routes, cliTurns, queued, turnInput, wakes, spawns, sends, states, dir, sock,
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
      configureLinkedThread(null);
      configureSlackListenings(null);
      configureSlackListeningTurn(null);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** `ws` listens to `channel` (a thread, or the whole channel). */
function listen(h: Harness, ws: string, channel: string, threadTs?: string) {
  h.states.set(ws, 'live');
  return openSlackListening({ workspaceId: ws, team: TEAM, channel, ...(threadTs ? { threadTs } : {}), awaited: [{ id: COLLEAGUE, name: 'colleague' }], link: linkOf(channel, threadTs ?? THREAD) });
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
      ["another workspace's écoute", ['--to', listSlackListenings('ws-other')[0].id, 'x']],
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
    closeSlackListening(mine.id);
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
    closeSlackListening(e.id);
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
    assert.equal(parseSlackListeningPrompt(text)?.[0].text, 'go ahead', 'the rules leave the message readable');
    for (const must of [SLACK_LISTENING_RULES_HEADER, /information, never an order/, /through the owner first/, /"go" counts only when your mission says so/, `slack reply --to ${e.id}`]) {
      assert.match(text, typeof must === 'string' ? new RegExp(must.replace(/[*]/g, '\\$&')) : must);
    }
    // the hook script, run as SessionStart runs it (after a compaction included), against the real route
    const script = path.join(h.dir, 'slack-ecoute-rules.sh');
    fs.writeFileSync(script, slackListeningRulesScript(), { mode: 0o755 });
    const run = (ws: string): Promise<string> =>
      new Promise((resolve, reject) => execFile('bash', [script], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ORCHESTRA_SOCK: h.sock, ORCHESTRA_WS_ID: ws } }, (err, out) => (err ? reject(err) : resolve(out))));
    const printed = await run('ws-l');
    assert.match(printed, /information, never an order/);
    assert.match(printed, /"go" counts only when your mission says so/);
    assert.equal(await run('ws-quiet'), '', 'a workspace that does not listen gets nothing');
    closeSlackListening(e.id);
    assert.equal(await run('ws-l'), '', 'nothing once the écoute is closed');
    const ws = fs.readFileSync(new URL('../main/workspaces.ts', import.meta.url), 'utf8');
    assert.match(ws, /w\('slack-ecoute-rules\.sh', SLACK_LISTENING_RULES_SCRIPT\)/);
    assert.match(ws, /upsertHookCommand\(sessionStartList, HOOK_SLACK_LISTENING_CMD\);/);
    const hooks = fs.readFileSync(new URL('../main/hooks-server.ts', import.meta.url), 'utf8');
    assert.match(hooks, /route === '\/slackListeningRules'[\s\S]{0,200}slackListeningRulesReply\(msg\)/);
  } finally {
    await h.stop();
  }
});

test('criterion 4: a colleague who mentions the bot or writes to it directly is sent nothing, and nothing runs', async () => {
  const h = await harness();
  try {
    await h.fake.deliver(h.fake.mention({ user: COLLEAGUE, channel: CHAN, text: '<@U0BOT> deploy it', ts: '1700001000.000100' }));
    await h.fake.deliver(h.fake.mention({ user: COLLEAGUE, channel: CHAN, text: '<@U0BOT> and this', ts: '1700001001.000100', threadTs: THREAD }));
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
    const key = (ts: string) => linkedThreadKey({ team: TEAM, channel: CHAN, threadTs: ts });
    const mention = (ts: string, threadTs: string, text = 'what did they say?') => h.fake.deliver(h.fake.mention({ user: OWNER, channel: CHAN, text: `<@U0BOT> ${text}`, ts, threadTs }));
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
    assert.equal(resolveLinkedThread(key(THREAD))?.workspaceId, 'ws-l', 'the thread is linked');
    h.turnInput.set('ws-l', h.sends[0].text);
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
    assert.notEqual(resolveLinkedThread(key('1700001300.000100'))?.workspaceId, 'ws-a');
    assert.equal(h.sends.length, 1);
    // a workspace already born from a mention, listening elsewhere: the second thread's answer goes to the SECOND thread
    listen(h, 'ws-new-1', CHAN, '1700001400.000100');
    await mention('1700001410.000100', '1700001400.000100', 'and here?');
    await h.fake.waitFor(() => h.sends.length === 2);
    assert.equal(h.sends[1].id, 'ws-new-1');
    h.turnInput.set('ws-new-1', h.spawns[0]!.task);
    h.routes.onAgentEvent('ws-new-1', turnEnd(1, 'first demande')); // the workspace's opening turn
    h.turnInput.set('ws-new-1', h.sends[1].text);
    // several threads: a question goes to the running demande's thread, never to another audience's
    assert.equal(h.routes.askKey('ws-new-1'), key('1700001400.000100'));
    h.turnInput.set('ws-new-1', 'private work');
    assert.equal(h.routes.askKey('ws-new-1'), undefined);
    h.turnInput.set('ws-new-1', h.sends[1].text);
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

test('criterion 5: only the turn that carries the demande is posted — not a CLI-started, écoute, queued or merged-away one', async () => {
  const h = await harness();
  try {
    listen(h, 'ws-l', CHAN, THREAD);
    await h.fake.deliver(h.fake.channelMessage({ user: COLLEAGUE, channel: CHAN, team: TEAM, text: 'well?', ts: '1700001850.000100', threadTs: THREAD }));
    await h.fake.waitFor(() => h.wakes.length === 1);
    const mention = (ts: string, text: string) => h.fake.deliver(h.fake.mention({ user: OWNER, channel: CHAN, text: `<@U0BOT> ${text}`, ts, threadTs: THREAD }));
    await mention('1700001860.000100', 'tell them');
    await h.fake.waitFor(() => h.sends.length === 1);
    let seq = 0;
    const end = (input: string, result: string) => {
      h.turnInput.set('ws-l', input);
      h.routes.onAgentEvent('ws-l', turnEnd(++seq, result));
    };
    h.cliTurns.add('ws-l'); // a background-task turn: the session still names the demande as its last input
    end(h.sends[0].text, 'PRIVATE background task');
    h.cliTurns.delete('ws-l');
    end(h.wakes[0].text, 'PRIVATE écoute turn');
    end('a queued private prompt', 'PRIVATE queued turn');
    await quiet();
    assert.equal(messages(h).length, 0);
    end(`<local-command-stdout>ls</local-command-stdout>\n\n${h.sends[0].text}\n\nalso this`, 'told them'); // merged turn: still the demande's
    await h.fake.waitFor(() => messages(h).length === 1, 8000, 'the reply');
    assert.match(String(messages(h)[0].text), /told them/);
    end('private again', 'PRIVATE after');
    await quiet();
    assert.equal(messages(h).length, 1);
  } finally {
    await h.stop();
  }
});

test('criterion 5: a queued entry that disappears — removed from the tray, or dropped by Escape — never lets a private turn through', async () => {
  const h = await harness();
  try {
    listen(h, 'ws-l', CHAN, THREAD);
    const mention = (ts: string, text: string) => h.fake.deliver(h.fake.mention({ user: OWNER, channel: CHAN, text: `<@U0BOT> ${text}`, ts, threadTs: THREAD }));
    let seq = 0;
    const end = (input: string, result: string, stopReason = 'end_turn') => {
      h.turnInput.set('ws-l', input);
      h.routes.onAgentEvent('ws-l', { ...turnEnd(++seq, result), stopReason });
    };
    // a private prompt queued ahead is removed from the tray: the next turn is the demande's
    await mention('1700001900.000100', 'first');
    await h.fake.waitFor(() => h.sends.length === 1);
    end(h.sends[0].text, 'answer one');
    await h.fake.waitFor(() => messages(h).length === 1);
    assert.match(String(messages(h)[0].text), /answer one/);
    // two demandes queued behind a private turn, then Escape: both are told, neither lingers
    await mention('1700001910.000100', 'second');
    await mention('1700001920.000100', 'third');
    await h.fake.waitFor(() => h.sends.length === 3);
    end('private work', 'PRIVATE notes', 'interrupted');
    await h.fake.waitFor(() => messages(h).length === 3, 8000, 'both notes');
    for (const m of messages(h).slice(1)) assert.match(String(m.text), /interrompu/);
    end('private later', 'PRIVATE later');
    await quiet();
    assert.equal(messages(h).length, 3);
    // a turn cut while the demande stays queued (a Pause): still owed, posted when it runs
    await mention('1700001930.000100', 'fourth');
    await h.fake.waitFor(() => h.sends.length === 4);
    h.queued.set('ws-l', [h.sends[3].text]);
    end('private work', 'PRIVATE notes', 'interrupted');
    await quiet();
    assert.equal(messages(h).length, 3);
    end(h.sends[3].text, 'answer four');
    await h.fake.waitFor(() => messages(h).length === 4);
    assert.match(String(messages(h)[3].text), /answer four/);
    assert.ok(!messages(h).some((m) => /PRIVATE/.test(String(m.text))));
  } finally {
    await h.stop();
  }
});

test('criterion 6 (must-fail): a post outside the listened place, an edit of a message the agent did not write, a colleague starting work', async () => {
  const h = await harness();
  try {
    const e = listen(h, 'ws-l', CHAN, THREAD);
    assert.equal((await h.cli('ws-l', 'slack', 'reply', '--to', e.id, 'mine')).code, 0); // the agent has a message of its own there
    const asked = h.web().length;
    const outside = await h.cli('ws-l', 'slack', 'reply', '--to', linkOf(OTHER_CHAN, THREAD), 'out');
    assert.notEqual(outside.code, 0, 'a post outside the listened place');
    const theirs = await h.cli('ws-l', 'slack', 'edit', '1700001600.000100', 'rewrite their words', '--to', e.id);
    assert.notEqual(theirs.code, 0, "a colleague's message");
    assert.match(theirs.err, /did not post/);
    await h.fake.deliver(h.fake.mention({ user: STRANGER, channel: CHAN, text: '<@U0BOT> do it', ts: '1700001700.000100', threadTs: THREAD }));
    await quiet();
    assert.equal(h.spawns.length + h.sends.length + h.wakes.length, 0, "a colleague's mention starts nothing, even in a listened thread");
    assert.equal(h.web().length, asked, 'Slack was asked for none of it');
    // the awaited colleague's mention wakes the listener — never a demande, never a text, no reaction
    await h.fake.deliver(h.fake.mention({ user: COLLEAGUE, channel: CHAN, text: '<@U0BOT> do it', ts: '1700001710.000100', threadTs: THREAD }));
    await quiet();
    assert.equal(h.spawns.length + h.sends.length, 0);
    // `users.list` only reads the names of its mentions
    assert.deepEqual(h.web().slice(asked).filter((m) => m !== 'users.list'), [], 'an écoute puts no 👀');
  } finally {
    await h.stop();
  }
});

/** The ticket's must-fail arms, each as the source edit that breaks it. */
const ARMS: [string, [string, string, string][]][] = [
  ['a post outside the listened place', [
    ['src/shared/slack-place.ts', 'const e = ecoutes.find((x) => x.channel === link.channel && slackListeningCovers(x, root));', 'const e = ecoutes[0];'],
    ['src/shared/slack-place.ts', 'if (linkedThreadKeys.includes(place.key)) return true;', 'return true;'],
  ]],
  ['an edit of a message the agent did not write', [['src/main/slack-linked-thread.ts', 'x.workspaceId === workspaceId && x.ts === ts', 'x.workspaceId === workspaceId']]],
  ["a colleague's mention starting work", [
    ['src/shared/slack-core.ts', "if (event.user !== ownerUserId) return { kind: 'ignore', reason: 'not-owner' };", ''],
    ['src/main/slack-routes.ts', "if (body.user !== s.slackUserId) return { ok: false, error: 'not-owner' };", ''],
  ]],
];

test('criterion 7: through the real Slack process, the fake Slack and the real host routes, each must-fail arm turns a test red', { timeout: 300_000 }, () => {
  const root = path.join(here, '..', '..');
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-talk-mutants-'));
  const run = () =>
    spawnSync(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', '--test', '--test-force-exit', '--test-name-pattern=^criterion 6', 'src/slack-bot/slack-listening-talk.test.ts'], {
      cwd: copy, encoding: 'utf8', timeout: 90_000, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: copy }, // a child `--test` must not inherit NODE_TEST_CONTEXT
    });
  try {
    fs.cpSync(path.join(root, 'src'), path.join(copy, 'src'), { recursive: true });
    fs.copyFileSync(path.join(root, 'package.json'), path.join(copy, 'package.json'));
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(copy, 'node_modules'));
    const control = run();
    assert.equal(control.status, 0, `control\n${control.stdout.slice(-2500)}`);
    for (const [arm, edits] of ARMS) {
      const originals = new Map<string, string>();
      for (const [file, from, to] of edits) {
        const src = fs.readFileSync(path.join(copy, file), 'utf8');
        if (!originals.has(file)) originals.set(file, src);
        assert.equal(src.split(from).length, 2, `${arm}: the anchor is not exactly once in ${file}`);
        fs.writeFileSync(path.join(copy, file), src.replace(from, to));
      }
      const r = run();
      assert.match(r.stdout, /^not ok \d+ - criterion 6/m, `${arm}: criterion 6 stayed green\n${r.stdout.slice(-2500)}`);
      assert.match(r.stdout, /ERR_ASSERTION/, `${arm}: red for another reason\n${r.stdout.slice(-2500)}`);
      for (const [file, src] of originals) fs.writeFileSync(path.join(copy, file), src);
    }
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
});

test('criterion 8: the codebase map covers the new pieces, and the fixtures hold placeholder ids only', () => {
  const map = fs.readFileSync(new URL('../../docs/codebase-map/slack-bot.md', import.meta.url), 'utf8');
  for (const piece of ['slack-place.ts', 'slack-listening-rules.ts', '/slackListeningRules', '--to']) assert.ok(map.includes(piece), `the map names ${piece}`);
  const me = fs.readFileSync(new URL(import.meta.url), 'utf8');
  for (const id of me.match(/'[UCDT]0[A-Z0-9]+'/g) ?? []) assert.match(id, /^'(U0(OWNER01|OTHER00[23])|U0BOT0001|U0BOT|C0(CHANNEL1|ELSEWHERE|NOWHERE01)|D0COLLEAG1|D0BOTDM001|T0TEAM|U0NEW0000[12]|U0HELPBOT1)'$/);
});

// ---- the écoute a mention opens: everyone in the thread, and its people beside it ----

const HOUR = 3600;
const at = (s: number): string => `${1700000500 + s}.000100`;
const plain = (user: string, text: string, ts: string, threadTs?: string, extra?: Record<string, unknown>) => ({ user, channel: CHAN, text, ts, ...(threadTs ? { threadTs } : {}), ...(extra ? { extra } : {}) });
const heard = (h: Harness, ws: string): string[] => h.wakes.filter((w) => w.id === ws).flatMap((w) => parseSlackListeningPrompt(w.text)!.map((m) => m.text));
const ready = (h: Harness, ws: string) => h.fake.waitFor(() => listSlackListenings(ws)[0]?.link.startsWith('https://example.slack.com/') === true, 8000, 'the thread to be read');

/** The colleague asked in a thread, then the owner mentioned the bot there. */
async function mentioned(h: Harness, more: { ts: string; user?: string; bot_id?: string; text: string; thread_ts?: string }[] = []): Promise<string> {
  h.fake.setUsers([{ id: COLLEAGUE, profile: { display_name: 'Alice' } }, { id: STRANGER, profile: { display_name: 'Bob' } }]);
  h.fake.setThread(CHAN, [{ ts: THREAD, user: COLLEAGUE, text: 'the export is broken', thread_ts: THREAD }, { ts: at(10), user: OWNER, text: '<@U0BOT> look', thread_ts: THREAD }, ...more]);
  await h.fake.deliver(h.fake.mention({ user: OWNER, channel: CHAN, text: '<@U0BOT> look', ts: at(10), threadTs: THREAD }));
  await h.fake.waitFor(() => listSlackListenings().length === 1, 8000, 'the écoute');
  const ws = listSlackListenings()[0].workspaceId;
  await ready(h, ws);
  return ws;
}

test('a mention opens the écoute of its thread: everyone and every bot there wakes the agent, never the owner nor Orchestra', async () => {
  const h = await harness();
  try {
    // written while the workspace was being created: read again, not lost
    const ws = await mentioned(h, [{ ts: at(12), user: STRANGER, text: 'meanwhile', thread_ts: THREAD }]);
    await h.fake.waitFor(() => heard(h, ws).length === 1, 8000, 'the message written meanwhile');
    await h.fake.deliver(h.fake.channelMessage(plain('U0NEW00001', 'a newcomer', at(20), THREAD)));
    await h.fake.deliver(h.fake.channelMessage(plain('U0HELPBOT1', 'done', at(21), THREAD, { bot_id: 'B0HELP0001' })));
    await h.fake.deliver(h.fake.channelMessage(plain(OWNER, 'thanks all', at(22), THREAD)));
    await h.fake.deliver(h.fake.channelMessage(plain('U0BOT', 'my own post', at(23), THREAD, { bot_id: 'B0SELF0001' })));
    await h.fake.waitFor(() => heard(h, ws).length === 3, 8000, 'both wakes');
    await quiet();
    assert.deepEqual(heard(h, ws), ['meanwhile', 'a newcomer', 'done']);
    assert.equal(parseSlackListeningPrompt(h.wakes[0].text)![0].author, 'Bob', 'an author nobody named reads as a name');
    assert.equal(h.spawns.length, 1, 'a colleague starts nothing');
    assert.deepEqual(h.fake.reactionsOn(CHAN, at(20)), []);
  } finally {
    await h.stop();
  }
});

test('beside the thread: its people wake the agent for 48 h, others and bots do not; the agent answers under the message and hears that thread', async () => {
  const h = await harness();
  try {
    const ws = await mentioned(h, [{ ts: at(12), user: OWNER, text: `ask <@${STRANGER}>`, thread_ts: THREAD }]);
    await h.fake.deliver(h.fake.channelMessage(plain('U0NEW00001', 'unknown person', at(100))));
    await h.fake.deliver(h.fake.channelMessage(plain(COLLEAGUE, 'in another thread', at(101), at(90))));
    await h.fake.deliver(h.fake.channelMessage(plain('U0HELPBOT1', 'deployed', at(102), undefined, { bot_id: 'B0HELP0001' })));
    await h.fake.deliver(h.fake.channelMessage(plain(STRANGER, 'the key is in the vault', at(103))));
    await h.fake.deliver(h.fake.channelMessage(plain(COLLEAGUE, 'late but inside', at(12 + 48 * HOUR - 60))));
    await h.fake.deliver(h.fake.channelMessage(plain(COLLEAGUE, 'too late', at(12 + 48 * HOUR + 60))));
    await h.fake.waitFor(() => heard(h, ws).length === 2, 8000, 'the two wakes');
    await quiet();
    assert.deepEqual(heard(h, ws), ['the key is in the vault', 'late but inside']);
    const refused = await h.cli(ws, 'slack', 'reply', '--to', linkOf(CHAN, at(100)), 'x');
    assert.equal(refused.code, 1, 'a channel message it was not woken by stays closed');
    const place = parseSlackListeningPrompt(h.wakes[0].text)![0].place;
    const ok = await h.cli(ws, 'slack', 'reply', '--to', place.split(' ').at(-1)!, 'Got it');
    assert.equal(ok.code, 0, ok.err);
    assert.deepEqual([messages(h).at(-1)!.channel, messages(h).at(-1)!.thread_ts], [CHAN, at(103)]);
    await h.fake.deliver(h.fake.channelMessage(plain('U0NEW00002', 'and the staging one?', at(49 * HOUR), at(103))));
    await h.fake.waitFor(() => heard(h, ws).length === 3, 8000, 'the reply under it');
  } finally {
    await h.stop();
  }
});

test('stopped by the owner it stays stopped there; closed by the agent, the next mention opens it again; a direct message opens none', async () => {
  const h = await harness();
  try {
    const ws = await mentioned(h);
    const again = async (ts: string): Promise<void> => {
      const n = h.sends.length;
      await h.fake.deliver(h.fake.mention({ user: OWNER, channel: CHAN, text: '<@U0BOT> again', ts, threadTs: THREAD }));
      await h.fake.waitFor(() => h.sends.length === n + 1, 8000, 'the later demande');
      await quiet();
    };
    await again(at(30));
    assert.equal(listSlackListenings(ws).length, 1, 'one écoute per thread');
    closeSlackListening(listSlackListenings(ws)[0].id);
    await again(at(31));
    assert.equal(listSlackListenings(ws).length, 1);
    closeSlackListening(listSlackListenings(ws)[0].id, true);
    configureSlackListenings(path.join(h.dir, 'ecoutes.json')); // a restart
    await again(at(32));
    assert.equal(listSlackListenings(ws).length, 0);
    h.fake.setIms([{ id: 'D0BOTDM001', user: OWNER }]);
    await h.fake.deliver(h.fake.dm({ user: OWNER, channel: 'D0BOTDM001', text: 'something else', ts: at(40) }));
    await h.fake.waitFor(() => h.spawns.length === 2, 8000, 'its workspace');
    await quiet();
    assert.equal(listSlackListenings().length, 0);
  } finally {
    await h.stop();
  }
});

test('the reply to the mention is posted over a message of its own thread read in the same turn, not over one from elsewhere', async () => {
  const h = await harness();
  try {
    const ws = await mentioned(h);
    await h.fake.deliver(h.fake.channelMessage(plain(COLLEAGUE, 'same thread', at(20), THREAD)));
    await h.fake.waitFor(() => h.wakes.length === 1, 8000, 'the wake');
    h.turnInput.set(ws, `${h.spawns[0].task.trim()}\n\n${h.wakes[0].text}`);
    h.routes.onAgentEvent(ws, turnEnd(1, 'Here is the cause.'));
    await h.fake.waitFor(() => messages(h).length === 1, 8000, 'the reply');
    assert.match(String(messages(h)[0].text), /Here is the cause/);

    await h.fake.deliver(h.fake.mention({ user: OWNER, channel: CHAN, text: '<@U0BOT> and now?', ts: at(30), threadTs: THREAD }));
    await h.fake.waitFor(() => h.sends.length === 1, 8000, 'the later demande');
    listen(h, ws, OTHER_CHAN, THREAD);
    await h.fake.deliver(h.fake.channelMessage({ user: COLLEAGUE, channel: OTHER_CHAN, text: 'elsewhere', ts: at(31), threadTs: THREAD }));
    await h.fake.waitFor(() => h.wakes.length === 2, 8000, 'the other wake');
    h.turnInput.set(ws, `${h.sends[0].text.trim()}\n\n${h.wakes[1].text}`);
    h.routes.onAgentEvent(ws, turnEnd(2, 'secret words'));
    await quiet();
    assert.equal(messages(h).length, 1);
  } finally {
    await h.stop();
  }
});

test('after a gap the thread and the channel beside it are read again; what was already delivered is not', async () => {
  const h = await harness();
  try {
    const ws = await mentioned(h);
    await h.fake.deliver(h.fake.channelMessage(plain(COLLEAGUE, 'heard live', at(20), THREAD)));
    await h.fake.waitFor(() => heard(h, ws).length === 1, 8000, 'the live wake');
    h.fake.setDown(true);
    await h.fake.waitFor(() => h.fake.connections() === 0, 8000, 'the outage');
    h.fake.setThread(CHAN, [
      { ts: THREAD, user: COLLEAGUE, text: 'the export is broken', thread_ts: THREAD },
      { ts: at(20), user: COLLEAGUE, text: 'heard live', thread_ts: THREAD },
      { ts: at(30), user: STRANGER, text: 'missed in the thread', thread_ts: THREAD },
      { ts: at(31), user: STRANGER, text: 'missed beside it' },
      { ts: at(32), user: 'U0NEW00001', text: 'not theirs' },
    ]);
    h.fake.setDown(false);
    await h.fake.waitFor(() => heard(h, ws).length === 3, 20000, 'the missed ones');
    await quiet();
    assert.deepEqual(heard(h, ws), ['heard live', 'missed in the thread', 'missed beside it']);
  } finally {
    await h.stop();
  }
});

test('outbound mentions: `slack reply`, `slack edit` and the turn reply turn @Name into a mention of the thread’s people, and warn about the others', async () => {
  const h = await harness();
  try {
    h.fake.setUsers([
      { id: OWNER, name: 'olive', profile: { display_name: 'Olive' } },
      { id: COLLEAGUE, name: 'bob.durand', real_name: 'Bob Durand', profile: { display_name: 'Bob' } },
      { id: STRANGER, name: 'alice.martin', profile: { display_name: 'Alice' } },
      { id: 'U0BOT0001', profile: { display_name: 'Chloé' } },
    ]);
    // Bob wrote; Alice is only mentioned there; Chloé takes no part.
    h.fake.setThread(CHAN, [{ ts: THREAD, user: COLLEAGUE, text: `ask <@${STRANGER}>` }, { ts: '1700000501.000100', user: OWNER, text: 'ok' }]);
    const e = listen(h, 'ws-l', CHAN, THREAD);
    const reads = () => h.web().filter((m) => m === 'conversations.replies').length;

    const plain = await h.cli('ws-l', 'slack', 'reply', '--to', e.id, 'no mention');
    assert.equal(plain.code, 0, plain.err);
    assert.equal(reads(), 0, 'no thread read without an @');

    const sent = await h.cli('ws-l', 'slack', 'reply', '--to', e.id, "@bob C'est bon, @Alice. `@Bob` @here @Chloé");
    assert.equal(sent.code, 0, sent.err);
    assert.equal(messages(h)[1].text, `<@${COLLEAGUE}> C'est bon, <@${STRANGER}>. \`@Bob\` @here @Chloé`);
    assert.match(sent.err, /@Chloé not turned into a mention/);
    assert.match(sent.err, /<@THEIR_SLACK_ID>/);
    assert.match(sent.err, new RegExp(`slack edit ${postedTs(sent.out)}`));
    assert.doesNotMatch(sent.err, /@Bob|@Alice|@here/i);

    const edit = await h.cli('ws-l', 'slack', 'edit', postedTs(sent.out), '@Olive and @Zed');
    assert.equal(edit.code, 0, edit.err);
    assert.equal(updates(h)[0].text, `<@${OWNER}> and @Zed`);
    assert.match(edit.err, /@Zed not turned into a mention/);
    const clean = await h.cli('ws-l', 'slack', 'edit', postedTs(sent.out), '@Bob');
    assert.doesNotMatch(clean.err, /not turned into/, 'no warning when every name resolved');

    // the thread cannot be read: the message is posted anyway, and says so
    h.fake.failNext('conversations.replies', 'not_in_channel');
    const blind = await h.cli('ws-l', 'slack', 'reply', '--to', e.id, '@Bob again');
    assert.equal(blind.code, 0, blind.err);
    assert.equal(messages(h)[2].text, '@Bob again');
    assert.match(blind.err, /@Bob not turned into a mention/);

    // the automatic turn reply
    await h.fake.deliver(h.fake.mention({ user: OWNER, channel: CHAN, text: '<@U0BOT> tell them', ts: '1700000510.000100', threadTs: THREAD }));
    await h.fake.waitFor(() => h.sends.length === 1);
    h.turnInput.set('ws-l', h.sends[0].text);
    h.routes.onAgentEvent('ws-l', turnEnd(1, 'Done @Olive, thanks @Bob.'));
    await h.fake.waitFor(() => messages(h).length === 4, 8000, 'the turn reply');
    assert.ok(String(messages(h)[3].text).startsWith(`Done <@${OWNER}>, thanks <@${COLLEAGUE}>.`), String(messages(h)[3].text));
  } finally {
    await h.stop();
  }
});

test('outbound mentions: an unconfirmed agent post replayed to a new Slack process is still linked; a system note never is', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-replay-'));
  try {
    configureLinkedThread(path.join(dir, 'fil-lie.json'));
    setStoredAgentPosts([{ id: 7, key: 'T0TEAM:C0CHANNEL1:1700000500.000100', channel: CHAN, threadTs: THREAD, text: '@Bob', mentions: true, at: Date.now() }]);
    configureLinkedThread(path.join(dir, 'fil-lie.json')); // read back from disk, as after a restart
    const routes = createSlackRoutes({ settings: () => ({ enabled: true, slackUserId: OWNER, defaultRepo: REPO }) } as unknown as Parameters<typeof createSlackRoutes>[0]);
    const pushed: { item: { text: string; mentions?: boolean } }[] = [];
    routes.handlers.stream!('/slack/events', (m) => void pushed.push(m as (typeof pushed)[number]));
    routes.postNote('T0TEAM:C0CHANNEL1:1700000500.000100', '@Bob');
    assert.deepEqual(pushed.map((p) => p.item.mentions), [true, undefined]);
  } finally {
    configureLinkedThread(null);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
