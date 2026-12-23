// Écoute Slack (#1076): may the bot hear a channel? The REAL Slack process (spawned like main spawns it) against the fake Slack,
// asked over main's REAL routes (`request('place-access')`). Assertions: what Slack received and what main is answered.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { serveRpc } from '../shared/acces-mobile-rpc.ts';
import { createSlackRoutes } from '../main/slack-routes.ts';
import { startFakeSlack, type FakeSlack } from './fake-slack.ts';
import type { SlackPlaceAccess } from '../shared/slack-ecoute-channel.ts';

const TOKENS = { bot: 'xoxb-1111-secret-bot-token-AAAA', app: 'xapp-1-secret-app-token-BBBB' };
const here = path.dirname(new URL(import.meta.url).pathname);

async function withBot(run: (fake: FakeSlack, access: (channel: string) => Promise<SlackPlaceAccess>) => Promise<void>): Promise<void> {
  const fake = await startFakeSlack(TOKENS);
  let connected = false;
  const routes = createSlackRoutes({
    settings: () => ({ enabled: true, slackUserId: 'U0OWNER01', defaultRepo: '/repos/demo' }),
    tokens: async () => TOKENS,
    repos: () => [],
    spawn: async () => ({ ok: false }),
    send: async () => {},
    workspaceState: () => 'gone',
    unarchive: async () => {},
    mobileBase: () => '',
    apiBase: () => fake.apiBase,
    setHealth: (h) => void (connected ||= h.state === 'connected'),
    featureHome: () => '/nonexistent',
  });
  const child = spawn(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', path.join(here, 'index.ts')], {
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
    stdio: ['pipe', 'ignore', 'ignore', 'pipe'],
  });
  const channel = child.stdio[3] as unknown as Parameters<typeof serveRpc>[0];
  (channel as unknown as { on(e: 'error', cb: () => void): void }).on('error', () => {});
  serveRpc(channel, routes.handlers);
  try {
    await fake.waitFor(() => connected && fake.connections() === 1, 15000, 'the Slack process to connect');
    await run(fake, (c) => routes.request('place-access', { channel: c }) as Promise<SlackPlaceAccess>);
  } finally {
    child.stdin!.end();
    child.kill('SIGTERM');
    await fake.close();
  }
}

const joins = (fake: FakeSlack): unknown[] => fake.calls.filter((c) => c.method === 'conversations.join').map((c) => c.body.channel);

test('a public channel without the bot: it joins, then the channel is readable', async () => {
  await withBot(async (fake, access) => {
    fake.setChannel('C0PUBLIC', { member: false });
    assert.deepEqual(await access('C0PUBLIC'), { ok: true, joined: true });
    assert.deepEqual(joins(fake), ['C0PUBLIC']);
    assert.deepEqual(await access('C0PUBLIC'), { ok: true, joined: false }, 'already in: no second join');
    assert.deepEqual(joins(fake), ['C0PUBLIC']);
  });
});

test('a private channel without the bot: refused with the invitation to type', async () => {
  await withBot(async (fake, access) => {
    fake.setChannel('G0PRIVATE', { private: true, member: false });
    const r = await access('G0PRIVATE');
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /\/invite @Orchestra/);
    assert.deepEqual(joins(fake), []);
  });
});

test('an app without the join permission is told so, by name', async () => {
  await withBot(async (fake, access) => {
    fake.setChannel('C0PUBLIC', { member: false });
    fake.setMissingScope('conversations.join', 'channels:join');
    const r = await access('C0PUBLIC');
    assert.match((r as { error: string }).error, /`channels:join`/);
  });
});
