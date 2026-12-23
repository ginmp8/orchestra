// Écoute Slack catch-up (#1077), one test per acceptance criterion, from SLACK's side: the REAL Slack process (spawned like main spawns it,
// fd 3) against the fake Slack, main's REAL routes, écoute store and host turn, a REAL bus.sqlite for the Pause. Only the last step of a
// turn (the SDK start) and the Admission reading are recorders. Every id below is a placeholder.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { serveRpc } from '../shared/acces-mobile-rpc.ts';
import { createSlackRoutes, type SlackRoutes } from '../main/slack-routes.ts';
import { configureFilLie } from '../main/slack-fil-lie.ts';
import { configureSlackEcoutes, listSlackEcoutes, openSlackEcoute } from '../main/slack-ecoute.ts';
import { configureSlackEcouteTurn, deliverSlackEcoute } from '../main/slack-ecoute-turn.ts';
import { parseSlackEcoutePrompt } from '../shared/slack-ecoute.ts';
import * as bus from '../main/bus.ts';
import * as busRuns from '../main/bus-runs.ts';
import { beginReprise, pauseRefusalWith, setRunPause } from '../main/bus-pause.ts';
import { DEFAULT_BUS_SWITCHES } from '../shared/bus-switches.ts';
import { startFakeSlack, type FakeSlack } from './fake-slack.ts';
import { createSlackApi } from './api.ts';

const OWNER = 'U0OWNER01';
const ALICE = 'U0ALICE002';
const BOB = 'U0BOB00003';
const STRANGER = 'U0OTHER004';
const TOKENS = { bot: 'xoxb-1111-secret-bot-token-AAAA', app: 'xapp-1-secret-app-token-BBBB' };
const CHAN = 'C0CHANNEL1';
const CHAN2 = 'C0CHANNEL2';
const here = path.dirname(new URL(import.meta.url).pathname);
const repo = path.resolve(here, '..', '..');

interface World {
  dir: string;
  fake: FakeSlack;
  routes: SlackRoutes;
  child: ChildProcess;
  /** Every host turn the SDK start saw, oldest first. */
  turns: { id: string; text: string }[];
  /** Turns a human would have typed (`sdkSend(…, 'human')`): an écoute must never produce one. */
  humanSends: string[];
  /** Behaviour of the next SDK start / Admission reading / Pause check, changed by a test. */
  host: { start: (id: string, text: string) => Promise<boolean>; held: () => boolean; paused: (id: string) => boolean };
  startBot(): Promise<void>;
  stopBot(): Promise<void>;
  /** The app / daemon restarts: new routes over the same files, a new Slack process. */
  restartHost(): Promise<void>;
  stop(): Promise<void>;
}

async function world(): Promise<World> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-ecoute-test-'));
  const fake = await startFakeSlack(TOKENS);
  const turns: World['turns'] = [];
  const humanSends: string[] = [];
  const host: World['host'] = {
    start: async () => true,
    held: () => false,
    paused: () => false,
  };
  const w = { dir, fake, turns, humanSends, host } as World;
  let healthy = 0;

  const makeRoutes = (): SlackRoutes => {
    configureFilLie(path.join(dir, 'fil-lie.json'));
    configureSlackEcoutes(path.join(dir, 'ecoutes.json'));
    configureSlackEcouteTurn({
      paused: (id) => w.host.paused(id),
      held: async () => w.host.held(),
      start: async (id, text) => {
        turns.push({ id, text });
        return w.host.start(id, text);
      },
    });
    return createSlackRoutes({
      settings: () => ({ enabled: true, slackUserId: OWNER, defaultRepo: '' }),
      tokens: async () => TOKENS,
      repos: () => [],
      spawn: async () => ({ ok: false, error: 'no spawn here' }),
      send: async (_id, text) => void humanSends.push(text),
      workspaceState: () => 'live',
      unarchive: async () => {},
      mobileBase: () => '',
      apiBase: () => fake.apiBase,
      setHealth: (h) => void (h.state === 'connected' && healthy++),
      featureHome: () => dir,
      ecoutes: { list: () => listSlackEcoutes(), deliver: deliverSlackEcoute, blocked: (id) => w.host.paused(id), delays: { blockedMs: 100, retryMs: 100, maxRetryMs: 300 } },
    });
  };

  w.routes = makeRoutes();
  w.startBot = async () => {
    const seen = healthy;
    const child = spawn(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', path.join(here, 'index.ts')], {
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    });
    child.stdout!.resume();
    child.stderr!.resume();
    const channel = child.stdio[3] as unknown as Parameters<typeof serveRpc>[0] & { on(e: 'error', cb: () => void): void };
    channel.on('error', () => {});
    serveRpc(channel, w.routes.handlers);
    w.child = child;
    await fake.waitFor(() => healthy > seen && fake.connections() === 1, 15000, 'the Slack process to connect');
  };
  w.stopBot = async () => {
    const child = w.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((r) => {
      child.once('exit', () => r());
      child.kill('SIGKILL');
    });
    await fake.waitFor(() => fake.connections() === 0, 5000, 'the socket to drop');
  };
  w.restartHost = async () => {
    await w.stopBot();
    w.routes.stopEcoutes();
    configureSlackEcoutes(null);
    w.routes = makeRoutes();
    await w.startBot();
  };
  w.stop = async () => {
    w.routes.stopEcoutes();
    await w.stopBot();
    await fake.close();
    configureFilLie(null);
    configureSlackEcoutes(null);
    configureSlackEcouteTurn(null);
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return w;
}

/** A Slack ts `n` seconds after now (every message of a test is after the écoute opened). */
const at = (n: number): string => (Date.now() / 1000 + n).toFixed(6);
const ROOT = '1700000000.000100';
const ROOT2 = '1700000000.000200';

function listen(channel = CHAN, threadTs = ROOT, workspaceId = 'ws-1') {
  return openSlackEcoute({
    workspaceId,
    team: 'T0TEAM',
    channel,
    threadTs,
    awaited: [
      { id: ALICE, name: 'Alice' },
      { id: BOB, name: 'Bob' },
    ],
    link: `https://example.slack.test/archives/${channel}/p1`,
  });
}

const reply = (ts: string, user: string, text: string, root = ROOT) => ({ ts, user, text, thread_ts: root });
const parent = (root = ROOT) => ({ ts: root, user: OWNER, text: 'the question', thread_ts: root });
const textsOf = (w: World): string[][] => w.turns.map((t) => (parseSlackEcoutePrompt(t.text) ?? []).map((m) => m.text));
const delivered = (i = 0): string | undefined => listSlackEcoutes()[i].lastDeliveredTs;
const reads = (w: World, method = 'conversations.replies') => w.fake.calls.filter((c) => c.method === method);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The Socket Mode link drops and comes back; returns once the new socket is up. */
async function reconnect(w: World): Promise<void> {
  const opens = w.fake.opens();
  w.fake.disconnect();
  await w.fake.waitFor(() => w.fake.opens() > opens && w.fake.connections() === 1, 15000, 'the reconnection');
}

test('1 reconnection: each listened place is read from the last delivered message; missed messages wake oldest first, in one turn', async () => {
  const w = await world();
  try {
    listen();
    listen(CHAN2, ROOT2);
    await w.startBot();
    const [m2, m1] = [at(20), at(10)];
    w.fake.setThread(CHAN, [parent(), reply(m2, BOB, 'second'), reply(m1, ALICE, 'first'), reply(at(12), STRANGER, 'noise'), reply(at(13), OWNER, 'mine'), reply(at(14), 'U0BOT', 'bot post')]);
    w.fake.setThread(CHAN2, [parent(ROOT2), reply(at(11), ALICE, 'other place', ROOT2)]);
    await reconnect(w);
    await w.fake.waitFor(() => w.turns.length === 2, 8000, 'one turn per place');
    assert.deepEqual(textsOf(w).sort(), [['first', 'second'], ['other place']]);
    assert.equal(delivered(0), m2);

    const m3 = at(30);
    w.fake.setThread(CHAN, [parent(), reply(m1, ALICE, 'first'), reply(m2, BOB, 'second'), reply(m3, ALICE, 'third')]);
    const before = reads(w).length;
    await reconnect(w);
    await w.fake.waitFor(() => w.turns.length === 3, 8000, 'the next gap');
    assert.deepEqual(textsOf(w)[2], ['third']);
    const read = reads(w).slice(before).find((c) => c.body.channel === CHAN)!;
    assert.equal(read.body.oldest, m2, 'read from the last delivered message');
  } finally {
    await w.stop();
  }
});

test('2 a message seen both live and by the catch-up wakes once (and a live one during the read joins the same turn)', async () => {
  const w = await world();
  try {
    listen();
    await w.startBot();
    const m1 = at(5);
    await w.fake.deliver(w.fake.threadMessage({ user: ALICE, channel: CHAN, text: 'live one', ts: m1, threadTs: ROOT }));
    await w.fake.waitFor(() => w.turns.length === 1, 8000, 'the live wake');
    w.fake.setThread(CHAN, [parent(), reply(m1, ALICE, 'live one')]);
    await reconnect(w);
    await w.fake.waitFor(() => reads(w).length >= 2, 8000, 'the catch-up read');
    await sleep(500);
    assert.equal(w.turns.length, 1, 'the same message did not wake twice');

    // The catch-up read is slowed by a 429; a newer live message arrives meanwhile: it must not overtake (the older one would be lost as « already delivered »).
    const [m2, m3] = [at(6), at(7)];
    w.fake.setThread(CHAN, [parent(), reply(m1, ALICE, 'live one'), reply(m2, BOB, 'missed'), reply(m3, ALICE, 'live two')]);
    w.fake.rateLimit('conversations.replies', 1, 1);
    const seen = reads(w).length;
    await reconnect(w);
    await w.fake.waitFor(() => reads(w).length > seen, 8000, 'the slowed read');
    await w.fake.deliver(w.fake.threadMessage({ user: ALICE, channel: CHAN, text: 'live two', ts: m3, threadTs: ROOT }));
    await w.fake.waitFor(() => w.turns.length === 2, 8000, 'the second wake');
    await sleep(500);
    assert.deepEqual(textsOf(w), [['live one'], ['missed', 'live two']]);
  } finally {
    await w.stop();
  }
});

test('3 a message counts as delivered only once the host accepted the turn; a crash in between delivers it again', async () => {
  const w = await world();
  try {
    listen();
    const m1 = at(5);
    w.fake.setThread(CHAN, [parent(), reply(m1, ALICE, 'answer')]);
    w.host.start = () => new Promise<boolean>(() => {}); // the host dies before it accepted the turn
    await w.startBot();
    await w.fake.waitFor(() => w.turns.length === 1, 8000, 'the turn being started');
    assert.equal(delivered(), undefined, 'not delivered while the host has not accepted');

    w.host.start = async () => true;
    await w.restartHost();
    await w.fake.waitFor(() => w.turns.length === 2, 8000, 'delivered again after the crash');
    assert.deepEqual(textsOf(w)[1], ['answer']);
    await w.fake.waitFor(() => delivered() === m1, 4000, 'recorded once accepted');

    // A turn the host REFUSES stays owed and is retried, unrecorded until accepted.
    const m2 = at(9);
    let refusals = 2;
    w.host.start = async () => {
      assert.equal(delivered(), m1, 'not recorded before the host accepted');
      return refusals-- <= 0;
    };
    await w.fake.deliver(w.fake.threadMessage({ user: BOB, channel: CHAN, text: 'more', ts: m2, threadTs: ROOT }));
    await w.fake.waitFor(() => delivered() === m2, 8000, 'accepted on a retry');
    assert.deepEqual(textsOf(w).slice(2), [['more'], ['more'], ['more']]);
  } finally {
    await w.stop();
  }
});

test('4 écoutes survive a restart of the app / daemon and of the Slack process', async () => {
  const w = await world();
  try {
    listen();
    await w.startBot();

    await w.stopBot(); // the Slack process dies; its messages arrive meanwhile
    w.fake.setThread(CHAN, [parent(), reply(at(5), ALICE, 'while the process was down')]);
    await w.startBot();
    await w.fake.waitFor(() => w.turns.length === 1, 8000, 'after a Slack process restart');

    await w.stopBot();
    w.fake.setThread(CHAN, [parent(), reply(at(8), BOB, 'while the host was down')]);
    await w.restartHost();
    await w.fake.waitFor(() => w.turns.length === 2, 8000, 'after an app / daemon restart');
    assert.deepEqual(textsOf(w), [['while the process was down'], ['while the host was down']]);
    assert.equal(listSlackEcoutes().length, 1, 'still open');
  } finally {
    await w.stop();
  }
});

test('5 an agent in Veille is resumed through the host start, behind the Admission gate, never as the human', async () => {
  const w = await world();
  try {
    listen();
    let underPressure = true;
    w.host.held = () => underPressure; // Admission: a sleeping member is not started under low memory
    w.fake.setThread(CHAN, [parent(), reply(at(5), ALICE, 'wake up')]);
    await w.startBot();
    await sleep(600);
    assert.equal(w.turns.length, 0, 'held by Admission');
    assert.equal(delivered(), undefined);

    underPressure = false;
    await w.fake.waitFor(() => w.turns.length === 1, 8000, 'resumed once the gate opens');
    assert.equal(w.turns[0].id, 'ws-1');
    assert.deepEqual(w.humanSends, [], 'not sent as the human');
  } finally {
    await w.stop();
  }
});

test('6 a paused agent is not woken during the Pause and gets everything at the Reprise', async () => {
  const w = await world();
  const db = bus.openBus(path.join(w.dir, 'bus.sqlite'));
  try {
    busRuns.startRun(db, { id: 'ws-1', kind: 'mission', coordinator: 'ws-1' }, { ...DEFAULT_BUS_SWITCHES, pause: true });
    const node = { id: 'ws-1', ownsRun: true } as never;
    w.host.paused = () => pauseRefusalWith({ getBus: () => db, getWorkspace: () => node }, node, 'auto') !== null;
    listen();
    await w.startBot();
    assert.equal(setRunPause(db, 'ws-1', true, 'ws-1'), 'paused');

    const [m1, m2] = [at(5), at(6)];
    w.fake.setThread(CHAN, [parent(), reply(m1, ALICE, 'missed during the pause')]);
    await reconnect(w);
    await w.fake.deliver(w.fake.threadMessage({ user: BOB, channel: CHAN, text: 'live during the pause', ts: m2, threadTs: ROOT }));
    await sleep(800);
    assert.equal(w.turns.length, 0, 'a paused agent is not woken');
    assert.equal(delivered(), undefined);

    beginReprise(db, 'ws-1', 'ws-1');
    assert.equal(w.host.paused('ws-1'), false, 'the Reprise released the agent');
    await w.fake.waitFor(() => w.turns.length === 1, 8000, 'the wake at the Reprise');
    assert.deepEqual(textsOf(w), [['missed during the pause', 'live during the pause']]);
    await sleep(500);
    assert.equal(w.turns.length, 1);
  } finally {
    db.close();
    await w.stop();
  }
});

test('7 a gap longer than one page is read completely, and Slack’s Retry-After is respected', async () => {
  const w = await world();
  try {
    listen();
    const all = Array.from({ length: 450 }, (_, i) => reply(at(5 + i / 1000), i % 3 === 0 ? STRANGER : ALICE, `m${i}`));
    w.fake.setThread(CHAN, [parent(), ...all]);
    w.fake.rateLimit('conversations.replies', 4, 1); // more 429s than an ordinary call retries
    await w.startBot();
    await w.fake.waitFor(() => w.turns.length === 1, 30000, 'the whole gap');
    assert.deepEqual(textsOf(w)[0], all.filter((m) => m.user === ALICE).map((m) => m.text));
    const calls = reads(w);
    assert.ok(calls.filter((c) => c.body.cursor).length >= 2, 'pages followed by cursor');
    for (let i = 1; i <= 4; i++) assert.ok(calls[i].at - calls[i - 1].at >= 950, `call ${i} waited the Retry-After`);
  } finally {
    await w.stop();
  }
});

test('7b a whole-channel place also reads the threads answered during the gap', async () => {
  const w = await world();
  try {
    openSlackEcoute({ workspaceId: 'ws-1', team: 'T0TEAM', channel: CHAN, awaited: [{ id: ALICE, name: 'Alice' }], link: 'https://example.slack.test/archives/C0CHANNEL1' });
    const [top, inThread] = [at(5), at(6)];
    w.fake.setThread(CHAN, [
      { ts: ROOT, user: STRANGER, text: 'old parent', reply_count: 1, latest_reply: inThread, thread_ts: ROOT },
      { ts: top, user: ALICE, text: 'top level' },
      reply(inThread, ALICE, 'reply in an old thread'),
    ]);
    await w.startBot();
    await w.fake.waitFor(() => w.turns.length === 1, 8000, 'the channel catch-up');
    assert.deepEqual(textsOf(w), [['top level', 'reply in an old thread']]);

    // The last delivered message is itself answered during the next gap: its thread is read too.
    await w.fake.waitFor(() => delivered() === inThread, 4000, 'the first delivery recorded');
    const [last, answer] = [at(8), at(9)];
    await w.fake.deliver(w.fake.threadMessage({ user: ALICE, channel: CHAN, text: 'last delivered', ts: last, threadTs: ROOT }));
    await w.fake.waitFor(() => delivered() === last, 8000, 'delivered');
    w.fake.setThread(CHAN, [{ ts: last, user: ALICE, text: 'last delivered', reply_count: 1, latest_reply: answer, thread_ts: last }, reply(answer, ALICE, 'answer under it', last)]);
    await reconnect(w);
    await w.fake.waitFor(() => w.turns.length === 3, 8000, 'the reply under the last delivered message');
    assert.deepEqual(textsOf(w)[2], ['answer under it']);
  } finally {
    await w.stop();
  }
});

test('8 must-fail guards in one flow: a missed message is read again, a paused agent is not woken, nothing is delivered before the host accepts', async () => {
  const w = await world();
  try {
    listen();
    let paused = true;
    w.host.paused = () => paused;
    const m1 = at(5);
    w.fake.setThread(CHAN, [parent(), reply(m1, ALICE, 'missed')]);
    await w.startBot();
    await sleep(600);
    assert.equal(w.turns.length, 0, 'paused: not woken');

    let accept = false;
    w.host.start = async () => accept;
    paused = false;
    await w.fake.waitFor(() => w.turns.length >= 2, 8000, 'retries while refused');
    assert.equal(delivered(), undefined, 'refused turns leave it undelivered');
    accept = true;
    await w.fake.waitFor(() => delivered() === m1, 8000, 'read again and delivered');
  } finally {
    await w.stop();
  }
});

test('9 the must-fail arms are mutants of the real source, run against this seam (scripts/slack-ecoute-catchup-mutants.mjs)', () => {
  execFileSync(process.execPath, [path.join(repo, 'scripts', 'slack-ecoute-catchup-mutants.mjs'), '--check-anchors'], { stdio: 'pipe' });
  const listed = execFileSync(process.execPath, [path.join(repo, 'scripts', 'slack-ecoute-catchup-mutants.mjs'), '--list'], { encoding: 'utf8' });
  for (const arm of ['missed-not-read-again', 'paused-woken', 'delivered-before-accept']) assert.ok(listed.includes(arm), arm);
});

test('10 the codebase map covers the catch-up, and the fixtures hold placeholder ids only (public repo)', () => {
  const map = fs.readFileSync(path.join(repo, 'docs', 'codebase-map', 'slack-bot.md'), 'utf8');
  assert.match(map, /#1077/);
  assert.match(map, /slack-ecoute-catchup\.ts/);
  const src = fs.readFileSync(new URL(import.meta.url), 'utf8');
  for (const id of src.match(/\b[UCDGTW](?=[A-Z0-9]*\d)[A-Z0-9]{7,}\b/g) ?? []) assert.match(id, /^[UCT]0(OWNER|ALICE|BOB|OTHER|CHANNEL|TEAM|BOT)/, id);
});

test('a background read waits a long Retry-After whole; an ordinary call keeps its cap', async () => {
  const waits: number[] = [];
  let n = 0;
  const limited = (async () => (n++ === 0 ? new Response('{}', { status: 429, headers: { 'retry-after': '90' } }) : new Response('{"ok":true}'))) as unknown as typeof fetch;
  const api = createSlackApi({ botToken: 'b', appToken: 'a', fetchImpl: limited, sleep: async (ms) => void waits.push(ms) });
  await api.call('conversations.replies', {}, { patient: true });
  n = 0;
  await api.call('chat.postMessage', {});
  assert.deepEqual(waits, [90_000, 30_000]);
});
