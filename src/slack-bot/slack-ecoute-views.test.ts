// #1079 — the écoutes as every view gets them: the REAL Slack process against the fake Slack, main's REAL routes, the real écoute store and the real views feed wired
// as slack-host wires it (Slack health from `/slack/health`, channel names asked to the process). Fixtures use only made-up people and channels (public repo).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { serveRpc } from '../shared/acces-mobile-rpc.ts';
import { createSlackRoutes } from '../main/slack-routes.ts';
import { closeSlackEcoute, listSlackEcoutes, openSlackEcoute } from '../main/slack-ecoute.ts';
import { createSlackEcouteViews } from '../main/slack-ecoute-views.ts';
import { startFakeSlack } from './fake-slack.ts';
import type { SlackEcouteSnapshot } from '../shared/slack-ecoute-view.ts';
import type { SlackBotHealth } from '../shared/slack-bot.ts';

const TOKENS = { bot: 'xoxb-1111-secret-bot-token-AAAA', app: 'xapp-1-secret-app-token-BBBB' };
const CHAN = 'C0CHANNEL1';
const here = path.dirname(new URL(import.meta.url).pathname);

async function harness() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-ecoute-views-'));
  const previous = process.env.ORCHESTRA_HOME;
  process.env.ORCHESTRA_HOME = home;
  const fake = await startFakeSlack(TOKENS);
  fake.setChannelName(CHAN, 'produit');
  const pushes: SlackEcouteSnapshot[] = [];
  let health: SlackBotHealth = { state: 'disconnected', reason: 'connexion en cours' };
  const routes = createSlackRoutes({
    settings: () => ({ enabled: true, slackUserId: 'U0OWNER01', defaultRepo: '/repos/demo' }),
    tokens: async () => TOKENS,
    repos: () => [],
    spawn: async () => ({ ok: false, error: 'unused' }),
    send: async () => {},
    workspaceState: () => 'live',
    unarchive: async () => {},
    mobileBase: () => undefined,
    apiBase: () => fake.apiBase,
    setHealth: (h) => {
      health = h;
      views.refresh();
    },
    info: () => {},
  });
  const views = createSlackEcouteViews({
    down: () => health.state !== 'connected',
    channelName: async (channel) => {
      const name = await routes.request('channel-name', { channel });
      return typeof name === 'string' ? name : undefined;
    },
    push: (s) => void pushes.push(s),
  });
  const child = spawn(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', path.join(here, 'index.ts')], {
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
    stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
  });
  child.stdout!.resume();
  child.stderr!.resume();
  const channel = child.stdio[3] as unknown as Parameters<typeof serveRpc>[0];
  (channel as unknown as { on(e: 'error', cb: () => void): void }).on('error', () => {});
  serveRpc(channel, routes.handlers);
  return {
    fake,
    views,
    pushes,
    last: () => pushes[pushes.length - 1],
    async connected() {
      await fake.waitFor(() => fake.connections() === 1 && health.state === 'connected', 15_000, 'the Slack process to connect');
    },
    async stop() {
      views.dispose();
      child.stdin!.end();
      child.kill('SIGTERM');
      await fake.close();
      if (previous === undefined) delete process.env.ORCHESTRA_HOME;
      else process.env.ORCHESTRA_HOME = previous;
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

const open = (workspaceId: string, awaited: string[], threadTs?: string) =>
  openSlackEcoute({
    workspaceId,
    team: 'T0TEAM',
    channel: CHAN,
    ...(threadTs ? { threadTs } : {}),
    awaited: awaited.map((name, i) => ({ id: `U0AWAIT${i}`, name })),
    link: 'https://demo.slack.com/archives/C0CHANNEL1/p1700000000000100',
  });

test('an opened écoute reaches every view with who, the channel name Slack gives and since when', async () => {
  const h = await harness();
  try {
    await h.connected();
    const before = Date.now();
    open('ws-1', ['Alice', 'Bob'], '1700000000.000100');
    await h.fake.waitFor(() => h.last()?.ecoutes[0]?.channelName === '#produit', 8000, 'the named push');
    const s = h.last();
    assert.equal(s.down, false);
    assert.equal(s.ecoutes.length, 1);
    assert.equal(s.ecoutes[0].workspaceId, 'ws-1');
    assert.deepEqual(s.ecoutes[0].awaited.map((a) => a.name), ['Alice', 'Bob']);
    assert.ok(s.ecoutes[0].openedAt >= before);
    assert.equal(h.views.snapshot().rev, s.rev, 'a pull with nothing new keeps the rev');
  } finally {
    await h.stop();
  }
});

test('Stop closes the écoute on the host and every view follows', async () => {
  const h = await harness();
  try {
    await h.connected();
    const a = open('ws-1', ['Alice']);
    const b = open('ws-2', ['Chloé']);
    await h.fake.waitFor(() => h.last()?.ecoutes.length === 2 && h.last().ecoutes.every((e) => e.channelName === '#produit'));
    const rev = h.last().rev;
    assert.equal(h.views.stop(a.id), true);
    assert.deepEqual(listSlackEcoutes().map((e) => e.id), [b.id], 'the host store no longer holds it');
    assert.deepEqual(h.last().ecoutes.map((e) => e.id), [b.id], 'pushed to the views');
    assert.ok(h.last().rev > rev);
    assert.equal(h.views.stop(a.id), false, 'already closed');
    closeSlackEcoute(b.id);
    assert.deepEqual(h.last().ecoutes, [], 'a close by the agent follows too');
  } finally {
    await h.stop();
  }
});

test('Slack going away turns the views down, without any écoute change', async () => {
  const h = await harness();
  try {
    await h.connected();
    open('ws-1', ['Alice']);
    await h.fake.waitFor(() => h.last()?.down === false && h.last().ecoutes[0]?.channelName === '#produit');
    await h.fake.close();
    await h.fake.waitFor(() => h.last().down === true, 15_000, 'the red push');
    assert.equal(h.last().ecoutes.length, 1, 'the écoute stays open');
  } finally {
    await h.stop();
  }
});

test('an écoute opened while Slack is down reads down, the channel id standing for its name', async () => {
  const h = await harness();
  try {
    open('ws-1', ['Alice']);
    const s = h.views.snapshot();
    assert.equal(s.down, true);
    assert.equal(s.ecoutes[0].channelName, CHAN);
  } finally {
    await h.stop();
  }
});
