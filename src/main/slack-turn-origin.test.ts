// #1232 — a turn that is not a request's own is never posted in its thread. The REAL routes and linked-thread file; only the session
// (the turn's input) and Slack's side of the outbox are faked. A restart mid-turn is proven with the real CLI (test:in-flight, #1238).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSlackRoutes, type SlackRoutes } from './slack-routes.ts';
import { configureLinkedThread, pendingSlackRequests, setPendingSlackRequests, recordLinkedThread } from './slack-linked-thread.ts';
import { SLACK_LISTENING_OPENING, type SlackListening } from '../shared/slack-listening.ts';

const OWNER = 'U0OWNER01';
const KEY = 'T0TEAM:C0CHANNEL1:1700000000.000100';
const WS = 'ws-linked';
const PRIVATE = 'PRIVATE-TEXT: only for the owner';

interface World {
  input: string | undefined;
  typed: string[];
  sent: string[];
  posts: { text: string; key: string; reactionTs: string }[];
  told: string[];
  seq: number;
  /** The running turn was started by the CLI itself. */
  cli: boolean;
  /** The Slack process confirms each post, as the real one does. */
  ack: boolean;
}

function world(opts: { ecoutes?: SlackListening[] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-origin-'));
  const file = path.join(dir, 'fil-lie.json');
  const w: World = { input: undefined, typed: [], sent: [], posts: [], told: [], seq: 0, ack: true, cli: false };
  configureLinkedThread(file);
  /** What a boot does: the table read again from disk, a new routes object, a Slack process that subscribes. */
  const boot = (): SlackRoutes => {
    configureLinkedThread(file);
    const routes = createSlackRoutes({
      settings: () => ({ enabled: true, slackUserId: OWNER, defaultRepo: '/repos/r' }),
      tokens: async () => ({}),
      repos: () => [{ name: 'r', path: '/repos/r', hasAccount: true }],
      spawn: async (i) => (w.sent.push(i.task), { ok: true, id: WS }),
      send: async (_id, text) => void w.sent.push(text),
      workspaceState: () => 'live',
      unarchive: async () => {},
      mobileBase: () => '',
      setHealth: () => {},
      featureHome: () => dir,
      ecoutes: () => opts.ecoutes ?? [],
      answerFromSlack: async () => ({ handled: true, outcome: 'answered' }),
      turnInput: () => w.input,
      typedInputs: () => w.typed,
      cliTurn: () => w.cli,
      tellOwner: (_id, text) => void w.told.push(text),
    });
    routes.handlers.stream!('/slack/events', (m) => {
      const msg = m as { t: string; item?: { id: number; text: string; key: string; reactionTs: string } };
      if (msg.t !== 'reply') return;
      w.posts.push(msg.item!);
      if (w.ack) void routes.handlers.call('/slack/replied', { id: msg.item!.id, ts: '1700000999.000100' });
    });
    return routes;
  };
  const done = (): void => {
    configureLinkedThread(null);
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { w, boot, done };
}

const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 20));
const ask = async (routes: SlackRoutes, text: string, ts: string): Promise<void> => {
  const r = (await routes.handlers.call('/slack/send', { user: OWNER, key: KEY, prompt: text, ts })) as { ok: boolean };
  assert.equal(r.ok, true);
};
/** The live event a host that watched the turn gets. */
const turnEnds = async (w: World, routes: SlackRoutes, resultText: string): Promise<void> => {
  routes.onAgentEvent(WS, { type: 'turn-end', seq: ++w.seq, at: w.seq, resultText, isError: false, stopReason: 'end_turn', durationMs: 5 });
  await settled();
};

for (const [label, ecoutes] of [
  ['no listening', []],
  ['listening', [{ id: 'e1', workspaceId: WS, team: 'T0TEAM', channel: 'C0OTHER', threadTs: '1.000001' } as unknown as SlackListening]],
] as const) {
  test(`a request still due, then a private turn (${label}): the private text is never posted`, async () => {
    const { w, boot, done } = world({ ecoutes: [...ecoutes] });
    try {
      recordLinkedThread(KEY, WS);
      const routes = boot();
      await ask(routes, 'recap my config', '1700000001.000100');
      w.input = 'bah alors ?';
      w.typed = ['bah alors ?'];
      await turnEnds(w, routes, PRIVATE);
      assert.equal(w.posts.length, 0, 'the private turn posts nothing');
      assert.equal(pendingSlackRequests(WS).length, 1, 'the request is still due');
      w.input = w.sent[0];
      w.typed = [w.sent[0]];
      await turnEnds(w, routes, 'THE RECAP');
      assert.equal(w.posts.length, 1);
      assert.match(w.posts[0].text, /THE RECAP/);
      assert.doesNotMatch(w.posts[0].text, /PRIVATE/);
    } finally {
      done();
    }
  });
}

test('a request still due that no turn carried and none will is told once, and posts nothing', async () => {
  const { w, boot, done } = world();
  try {
    recordLinkedThread(KEY, WS);
    const routes = boot();
    await ask(routes, 'recap my config', '1700000001.000100');
    setPendingSlackRequests(WS, pendingSlackRequests(WS).map((d) => ({ ...d, at: d.at - 10 * 60_000 })));
    w.input = 'bah alors ?';
    w.typed = ['bah alors ?'];
    await turnEnds(w, routes, PRIVATE);
    await turnEnds(w, routes, PRIVATE);
    assert.equal(w.posts.length, 0);
    assert.equal(w.told.length, 1);
    assert.equal(pendingSlackRequests(WS).length, 1, 'kept: its own turn may still come');
  } finally {
    done();
  }
});

test('a turn that also read a message the owner typed in Orchestra posts nothing and says so', async () => {
  const { w, boot, done } = world();
  try {
    recordLinkedThread(KEY, WS);
    const routes = boot();
    await ask(routes, 'recap my config', '1700000001.000100');
    w.input = `${w.sent[0]}\n\nand my salary is private`;
    w.typed = [w.sent[0], 'and my salary is private'];
    await turnEnds(w, routes, PRIVATE);
    assert.equal(w.posts.length, 0);
    assert.equal(w.told.length, 1);
    assert.deepEqual(pendingSlackRequests(WS), [], 'never answered by a later turn');
  } finally {
    done();
  }
});

test('an écoute message read during the request turn keeps the answer out of the thread', async () => {
  const { w, boot, done } = world();
  try {
    recordLinkedThread(KEY, WS);
    const routes = boot();
    await ask(routes, 'recap my config', '1700000001.000100');
    w.input = `${w.sent[0]}\n\n${SLACK_LISTENING_OPENING}\n\n(a colleague's private words)`;
    w.typed = [w.sent[0]];
    await turnEnds(w, routes, PRIVATE);
    assert.equal(w.posts.length, 0);
    assert.equal(w.told.length, 1);
  } finally {
    done();
  }
});

test('a request stored without its text (an older version) is never answered by a turn: the owner is told', async () => {
  const { w, boot, done } = world();
  try {
    recordLinkedThread(KEY, WS);
    boot();
    setPendingSlackRequests(WS, [{ ts: '1700000001.000100', at: Date.now(), key: KEY }]);
    const routes = boot();
    w.input = 'bah alors ?';
    w.typed = ['bah alors ?'];
    await turnEnds(w, routes, PRIVATE);
    assert.equal(w.posts.length, 0);
    assert.equal(w.told.length, 1);
    assert.deepEqual(pendingSlackRequests(WS), []);
  } finally {
    done();
  }
});

test("a new thread's first request is bound to its own turn too", async () => {
  const { w, boot, done } = world();
  try {
    const routes = boot();
    const r = (await routes.handlers.call('/slack/start', { user: OWNER, key: KEY, repoPath: '/repos/r', prompt: 'go', ts: '1700000000.000100' })) as { ok: boolean };
    assert.equal(r.ok, true);
    w.input = 'typed in Orchestra';
    w.typed = [w.input];
    await turnEnds(w, routes, PRIVATE);
    assert.equal(w.posts.length, 0);
    w.input = w.sent[0];
    w.typed = [w.sent[0]];
    await turnEnds(w, routes, 'DONE');
    assert.equal(w.posts.length, 1);
    assert.match(w.posts[0].text, /DONE/);
  } finally {
    done();
  }
});

test('a reply Slack never confirmed is offered again after a restart; a confirmed one is not', async () => {
  const { w, boot, done } = world();
  try {
    recordLinkedThread(KEY, WS);
    const routes = boot();
    await ask(routes, 'recap my config', '1700000001.000100');
    w.ack = false; // the app restarts before Slack answered
    w.input = w.sent[0];
    w.typed = [w.sent[0]];
    await turnEnds(w, routes, 'THE RECAP');
    w.ack = true;
    boot();
    await settled();
    assert.equal(w.posts.length, 2, 'the same reply again');
    assert.equal(w.posts[1].reactionTs, '1700000001.000100', 'with its reaction swap');
    boot();
    await settled();
    assert.equal(w.posts.length, 2);
  } finally {
    done();
  }
});

test('a question asked by a CLI-started turn is never answered with the previous turn', async () => {
  const { w, boot, done } = world();
  const DM = 'T0TEAM:D0OWNERDM1:1700000000.000500';
  try {
    recordLinkedThread(DM, WS, { question: 'r1' });
    const routes = boot();
    w.cli = true;
    w.input = 'the previous turn'; // what the session still holds
    await routes.handlers.call('/slack/answer', { user: OWNER, key: DM, text: 'yes', ts: '1700000001.000100' });
    w.cli = false;
    await turnEnds(w, routes, PRIVATE);
    assert.equal(w.posts.length, 0);
  } finally {
    done();
  }
});

test('at a host start, a request still owed by a workspace whose turn is not seen again is told once', async () => {
  const { w, boot, done } = world();
  try {
    recordLinkedThread(KEY, WS);
    await ask(boot(), 'recap my config', '1700000001.000100');
    boot().tellUnseen(new Set([WS])); // its turn still runs, or its end is kept: nothing to say
    assert.equal(w.told.length, 0);
    const after = boot();
    after.tellUnseen(new Set(), Date.now() - 10 * 60_000); // sent since that start: not lost
    assert.equal(w.told.length, 0);
    after.tellUnseen(new Set());
    after.tellUnseen(new Set());
    assert.equal(w.told.length, 1);
    assert.equal(w.posts.length, 0);
    assert.equal(pendingSlackRequests(WS).length, 1);
  } finally {
    done();
  }
});
