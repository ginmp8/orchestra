// The mentions of a listened message carry the person's name. Ids and names are invented (public repo).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBot } from './bot.ts';

test('a listened message reaches the host with its mentions named; the names are never waited for', async () => {
  const got: string[] = [];
  let taken = false;
  let lists = 0;
  let release = (): void => {};
  const listed = new Promise<void>((r) => (release = r));
  const bot = createBot({
    log: () => {},
    rpc: { call: async (route, body) => (route === '/slack/ecoute' ? (got.push(String(body.text)), { ok: true, taken }) : { ok: true }) },
    api: { call: async (method) => (method === 'users.list' ? (lists++, await listed, { ok: true, members: [{ id: 'U0ALICE01', name: 'alice', profile: { display_name: 'Alice' } }] }) : { ok: true }) },
  });
  const say = (ts: string): Promise<void> => bot.onEvent({ team_id: 'T0TEAM', event: { type: 'message', channel: 'C0CHANNEL1', channel_type: 'channel', user: 'U0BOB0001', ts, text: 'merci <@U0ALICE01> et <@U0OTHER01>' } });
  await bot.start();
  await say('1700000000.000100');
  assert.equal(lists, 0, 'a message nobody listens to asks Slack nothing');
  got.length = 0;
  taken = true;
  await say('1700000001.000100');
  release();
  await new Promise((r) => setTimeout(r, 10));
  await say('1700000002.000100');
  assert.deepEqual(got, ['merci <@U0ALICE01> et <@U0OTHER01>', 'merci <@U0ALICE01|Alice> et <@U0OTHER01>']);
});
