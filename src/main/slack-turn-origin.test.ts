// #1232 — a linked thread's reply survives a restart mid-turn, and a turn that is not the request's own is never posted.
// The REAL routes and linked-thread file; only the session (turn input, transcript) and Slack's side of the outbox are faked.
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
  held: boolean;
  record: { inFlight: boolean; transcript: string | null } | null;
  sent: string[];
  posts: { text: string; key: string; reactionTs: string }[];
  told: string[];
  lines: string[];
  seq: number;
  /** The running turn was started by the CLI itself. */
  cli: boolean;
  /** Holds the transcript read back, as a slow disk does. */
  reading: Promise<void> | null;
  /** The Slack process confirms each post, as the real one does. */
  ack: boolean;
}

function world(opts: { ecoutes?: SlackListening[] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-origin-'));
  const file = path.join(dir, 'fil-lie.json');
  const w: World = { input: undefined, typed: [], held: false, record: null, sent: [], posts: [], told: [], lines: [], seq: 0, ack: true, cli: false, reading: null };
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
      turnHeld: () => w.held,
      turnRecord: async () => (await w.reading, w.record),
      cliTurn: () => w.cli,
      tellOwner: (_id, text) => void w.told.push(text),
      settleDelayMs: 5,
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

const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 60));
const connected = async (routes: SlackRoutes): Promise<void> => {
  await routes.handlers.call('/slack/health', { state: 'connected' });
  await settled();
};
const ask = async (routes: SlackRoutes, text: string, ts: string): Promise<void> => {
  const r = (await routes.handlers.call('/slack/send', { user: OWNER, key: KEY, prompt: text, ts })) as { ok: boolean };
  assert.equal(r.ok, true);
};
/** The live event a host that watched the turn gets. */
const turnEnds = async (w: World, routes: SlackRoutes, resultText: string): Promise<void> => {
  routes.onAgentEvent(WS, { type: 'turn-end', seq: ++w.seq, at: w.seq, resultText, isError: false, stopReason: 'end_turn', durationMs: 5 });
  await settled();
};

// The CLI's transcript lines, as 2.1.355 writes them.
const stamp = (): string => new Date().toISOString();
const userLine = (content: string): string => JSON.stringify({ type: 'user', uuid: `u${Math.random()}`, timestamp: stamp(), message: { role: 'user', content } });
const queuedLine = (prompt: string): string => JSON.stringify({ type: 'attachment', uuid: `a${Math.random()}`, timestamp: stamp(), attachment: { type: 'queued_command', commandMode: 'prompt', prompt } });
const replyLine = (text: string, stop = 'end_turn'): string => JSON.stringify({ type: 'assistant', uuid: `r${Math.random()}`, timestamp: stamp(), message: { id: `m${Math.random()}`, role: 'assistant', stop_reason: stop, content: [{ type: 'text', text }] } });
const transcript = (w: World, ...lines: string[]): void => {
  w.lines.push(...lines);
  w.record = { inFlight: false, transcript: w.lines.join('\n') };
};

test('restart during the request turn, the turn ends while nobody is attached: its reply is posted once', async () => {
  const { w, boot, done } = world();
  try {
    recordLinkedThread(KEY, WS);
    const before = boot();
    await ask(before, 'recap my config', '1700000001.000100');
    const after = boot(); // the app restarted mid-turn: no session is attached, no turn-end will ever come
    w.record = { inFlight: true, transcript: userLine(w.sent[0]) };
    await connected(after);
    assert.equal(w.posts.length, 0, 'nothing while the turn still runs');
    transcript(w, userLine(w.sent[0]), replyLine('THE RECAP'));
    await connected(after);
    assert.equal(w.posts.length, 1);
    assert.match(w.posts[0].text, /THE RECAP/);
    assert.equal(w.posts[0].key, KEY);
    assert.equal(w.posts[0].reactionTs, '1700000001.000100');
    await connected(after);
    await connected(boot()); // and the next restart
    assert.equal(w.posts.length, 1, 'posted once');
    assert.deepEqual(w.told, []);
  } finally {
    done();
  }
});

test('restart, the session re-attached mid-turn: the turn end the host cannot attribute is read from the transcript, once', async () => {
  const { w, boot, done } = world();
  try {
    recordLinkedThread(KEY, WS);
    await ask(boot(), 'recap my config', '1700000001.000100');
    const after = boot();
    transcript(w, userLine(w.sent[0]), replyLine('THE RECAP'));
    w.input = undefined; // a re-attached session never saw the turn's input
    await turnEnds(w, after, 'THE RECAP');
    assert.equal(w.posts.length, 1);
    assert.match(w.posts[0].text, /THE RECAP/);
    await turnEnds(w, after, 'THE RECAP');
    assert.equal(w.posts.length, 1);
  } finally {
    done();
  }
});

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

test('the incident: lost turn end, then a private turn — the request gets its own answer, the private text none', async () => {
  const { w, boot, done } = world();
  try {
    recordLinkedThread(KEY, WS);
    await ask(boot(), 'recap my config', '1700000001.000100');
    const after = boot();
    transcript(w, userLine(w.sent[0]), replyLine('THE RECAP'), userLine('bah alors ?'), replyLine(PRIVATE));
    w.input = 'bah alors ?';
    w.typed = ['bah alors ?'];
    await turnEnds(w, after, PRIVATE);
    assert.equal(w.posts.length, 1);
    assert.match(w.posts[0].text, /THE RECAP/);
    assert.doesNotMatch(w.posts[0].text, /PRIVATE/);
  } finally {
    done();
  }
});

test('a request whose turn cannot be found posts nothing, and the owner is told once in Orchestra', async () => {
  const { w, boot, done } = world();
  try {
    recordLinkedThread(KEY, WS);
    const routes = boot();
    await ask(routes, 'recap my config', '1700000001.000100');
    setPendingSlackRequests(WS, pendingSlackRequests(WS).map((d) => ({ ...d, at: d.at - 10 * 60_000 })));
    transcript(w, userLine('bah alors ?'), replyLine(PRIVATE));
    w.input = 'bah alors ?';
    w.typed = ['bah alors ?'];
    await turnEnds(w, routes, PRIVATE);
    await turnEnds(w, routes, PRIVATE);
    assert.equal(w.posts.length, 0);
    assert.equal(w.told.length, 1);
  } finally {
    done();
  }
});

test('a turn that also read a message the owner typed in Orchestra posts nothing and says so (live and from the transcript)', async () => {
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

    await ask(routes, 'second request', '1700000002.000100');
    const after = boot();
    transcript(w, userLine(w.sent[1]), queuedLine('and my salary is private'), replyLine(PRIVATE));
    await connected(after);
    assert.equal(w.posts.length, 0);
    assert.equal(w.told.length, 2);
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

// What a fresh-eyes review found.

test('a scheduled wake after the request turn does not take its place', async () => {
  const { w, boot, done } = world();
  try {
    recordLinkedThread(KEY, WS);
    await ask(boot(), 'recap my config', '1700000001.000100');
    const after = boot();
    const wake = JSON.stringify({ type: 'user', isMeta: true, turnOrigin: 'scheduled', promptId: 'p2', uuid: 'w1', timestamp: stamp(), message: { role: 'user', content: 'check the build' } });
    transcript(w, userLine(w.sent[0]), replyLine('THE RECAP'), wake, replyLine(PRIVATE));
    await connected(after);
    assert.equal(w.posts.length, 1);
    assert.doesNotMatch(w.posts[0].text, /PRIVATE/);
  } finally {
    done();
  }
});

test('a picture sent with no text is something the owner said', async () => {
  const { w, boot, done } = world();
  try {
    recordLinkedThread(KEY, WS);
    await ask(boot(), 'recap my config', '1700000001.000100');
    const after = boot();
    const picture = JSON.stringify({ type: 'attachment', uuid: 'i1', timestamp: stamp(), attachment: { type: 'queued_command', commandMode: 'prompt', prompt: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } }] } });
    transcript(w, userLine(w.sent[0]), picture, replyLine(PRIVATE));
    await connected(after);
    assert.equal(w.posts.length, 0);
    assert.equal(w.told.length, 1);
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
    await connected(boot());
    assert.equal(w.posts.length, 2, 'the same reply again');
    assert.equal(w.posts[1].reactionTs, '1700000001.000100', 'with its reaction swap');
    await connected(boot());
    assert.equal(w.posts.length, 2);
  } finally {
    done();
  }
});

test('interrupting a private turn does not throw away a request whose answer was not posted yet', async () => {
  const { w, boot, done } = world();
  try {
    recordLinkedThread(KEY, WS);
    await ask(boot(), 'recap my config', '1700000001.000100');
    const after = boot();
    transcript(w, userLine(w.sent[0]), replyLine('THE RECAP'));
    w.input = 'private work';
    w.typed = ['private work'];
    after.onAgentEvent(WS, { type: 'turn-end', seq: 9, at: 9, resultText: null, isError: false, stopReason: 'interrupted', durationMs: 5 });
    await settled();
    assert.equal(w.posts.length, 1);
    assert.match(w.posts[0].text, /THE RECAP/);
  } finally {
    done();
  }
});

test('a question of the direct messages answered after a restart is replied to there', async () => {
  const { w, boot, done } = world();
  const DM = 'T0TEAM:D0OWNERDM1:1700000000.000500';
  try {
    recordLinkedThread(DM, WS, { question: 'r1', asked: 'work typed in Orchestra' });
    const routes = boot();
    w.input = undefined; // the re-attached session does not know the turn's input
    const r = (await routes.handlers.call('/slack/answer', { user: OWNER, key: DM, text: 'yes', ts: '1700000001.000100' })) as { handled?: boolean };
    assert.equal(r.handled, true);
    transcript(w, userLine('work typed in Orchestra'), replyLine('USED YES'));
    await connected(routes);
    assert.equal(w.posts.length, 1);
    assert.equal(w.posts[0].key, DM);
    assert.match(w.posts[0].text, /USED YES/);
  } finally {
    done();
  }
});

test('a blocking Stop hook or a reply cut at the token limit: the final answer, not the draft', async () => {
  const { w, boot, done } = world();
  try {
    recordLinkedThread(KEY, WS);
    await ask(boot(), 'recap my config', '1700000001.000100');
    const after = boot();
    const opener = JSON.stringify({ ...JSON.parse(userLine(w.sent[0])), promptId: 'p1' });
    const hook = JSON.stringify({ type: 'user', isMeta: true, promptId: 'p1', uuid: 'h1', timestamp: stamp(), message: { role: 'user', content: 'Stop hook feedback: not done' } });
    transcript(w, opener, replyLine('DRAFT'), hook, replyLine('FINAL'));
    await connected(after);
    assert.equal(w.posts.length, 1);
    assert.match(w.posts[0].text, /FINAL/);
    assert.doesNotMatch(w.posts[0].text, /DRAFT/);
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
    transcript(w, userLine('the previous turn'), replyLine('OLD ANSWER'));
    w.cli = false;
    await connected(routes);
    assert.equal(w.posts.length, 0);
  } finally {
    done();
  }
});

test('a cut turn: two requests one unseen turn answered get one reply, and a restart while the transcript is read loses none', async () => {
  const { w, boot, done } = world();
  try {
    recordLinkedThread(KEY, WS);
    const first = boot();
    await ask(first, 'one', '1700000001.000100');
    await ask(first, 'two', '1700000002.000100');
    const after = boot();
    transcript(w, userLine(w.sent.join('\n\n')), replyLine('BOTH'));
    let release!: () => void;
    w.reading = new Promise<void>((r) => (release = r));
    w.input = 'private work';
    after.onAgentEvent(WS, { type: 'turn-end', seq: 9, at: 9, resultText: null, isError: false, stopReason: 'interrupted', durationMs: 5 });
    assert.equal(pendingSlackRequests(WS).length, 2, 'still owed on disk while the transcript is read');
    release();
    await settled();
    assert.equal(w.posts.length, 1);
    assert.match(w.posts[0].text, /BOTH/);
    assert.deepEqual(pendingSlackRequests(WS), []);
  } finally {
    done();
  }
});
