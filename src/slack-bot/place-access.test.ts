import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ensurePlaceReadable } from './place-access.ts';
import type { SlackApi, SlackApiResult } from './api.ts';
import { slackHeardMessageFrom } from '../shared/slack-ecoute-channel.ts';

/** `answers[method]` in call order (the last one repeats); `calls` = the methods asked. */
function api(answers: Record<string, SlackApiResult[]>): SlackApi & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    call: async (method) => {
      calls.push(method);
      const q = answers[method] ?? [{ ok: false, error: 'unexpected' }];
      return q.length > 1 ? q.shift()! : q[0];
    },
  };
}

test('a readable channel is not joined', async () => {
  const a = api({ 'conversations.history': [{ ok: true }] });
  assert.deepEqual(await ensurePlaceReadable(a, 'C0ONE'), { ok: true, joined: false });
  assert.deepEqual(a.calls, ['conversations.history']);
});

test('a public channel without the bot is joined, then read again', async () => {
  const a = api({ 'conversations.history': [{ ok: false, error: 'not_in_channel' }, { ok: true }], 'conversations.join': [{ ok: true }] });
  assert.deepEqual(await ensurePlaceReadable(a, 'C0ONE'), { ok: true, joined: true });
  assert.deepEqual(a.calls, ['conversations.history', 'conversations.join', 'conversations.history']);
});

test('a private channel without the bot: refused with the invitation, never joined', async () => {
  const a = api({ 'conversations.history': [{ ok: false, error: 'channel_not_found' }] });
  const r = await ensurePlaceReadable(a, 'G0PRIV');
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /\/invite @Orchestra/);
  assert.deepEqual(a.calls, ['conversations.history']);
});

test('a missing permission is named as such, not as a missing invitation', async () => {
  const a = api({ 'conversations.history': [{ ok: false, error: 'not_in_channel' }], 'conversations.join': [{ ok: false, error: 'missing_scope', needed: 'channels:join' }] });
  const r = await ensurePlaceReadable(a, 'C0ONE');
  assert.match((r as { error: string }).error, /lacks `channels:join`.*reinstall/);
  assert.doesNotMatch((r as { error: string }).error, /invite/);
});

test('joined but still unreadable is a refusal', async () => {
  const a = api({ 'conversations.history': [{ ok: false, error: 'not_in_channel' }], 'conversations.join': [{ ok: true }] });
  assert.equal((await ensurePlaceReadable(a, 'C0ONE')).ok, false);
});

const payload = (event: Record<string, unknown>) => ({ team_id: 'T0TEAM', event: { type: 'message', channel: 'C0ONE', channel_type: 'channel', ts: '1700000001.000100', ...event } });

test('a heard message: top level, threaded, with a mention, or a bot speaking in an attachment', () => {
  assert.equal(slackHeardMessageFrom(payload({ user: 'U0ALICE', text: 'here' }))?.threadTs, undefined);
  assert.equal(slackHeardMessageFrom(payload({ user: 'U0ALICE', text: 'here', thread_ts: '1700000000.000100' }))?.threadTs, '1700000000.000100');
  assert.equal(slackHeardMessageFrom(payload({ user: 'U0ALICE', text: '<@U0BOT> here' }))?.user, 'U0ALICE');
  const hook = slackHeardMessageFrom(payload({ subtype: 'bot_message', bot_id: 'B0DEPLOY', text: '', attachments: [{ fallback: 'deployment finished' }] }));
  assert.equal(hook?.user, 'B0DEPLOY');
  assert.match(hook!.text, /deployment finished/);
  const blocks = slackHeardMessageFrom(payload({ subtype: 'bot_message', bot_id: 'B0DEPLOY', text: '', blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'deployment finished' } }] }));
  assert.equal(blocks?.text, 'deployment finished');
});

test('edits, deletions, joins and direct messages are not heard', () => {
  for (const subtype of ['message_changed', 'message_deleted', 'channel_join']) assert.equal(slackHeardMessageFrom(payload({ subtype, user: 'U0ALICE', text: 'x' })), null, subtype);
  assert.equal(slackHeardMessageFrom(payload({ channel_type: 'im', user: 'U0ALICE', text: 'x' })), null);
});
