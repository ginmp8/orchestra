// Écoute Slack (#1076): may the bot hear this channel, and if not, can it get in by itself? Runs in the Slack process (the only holder of
// the token). A public channel is joined; a private one needs an invitation. Slack's codes go back to main, which words the refusal.

import type { SlackApi, SlackApiResult } from './api.ts';

export type SlackPlaceAccess = { ok: true; joined: boolean } | { ok: false; method: string; error: string; needed?: string };

/** Reading one message is the membership proof: a bot token gets `not_in_channel` on a public channel it has not joined. */
const probe = (api: SlackApi, channel: string): Promise<SlackApiResult> => api.call('conversations.history', { channel, limit: 1 });

const refused = (method: string, r: SlackApiResult): SlackPlaceAccess => ({ ok: false, method, error: String(r.error ?? 'failed'), ...(typeof r.needed === 'string' ? { needed: r.needed } : {}) });

export async function ensurePlaceReadable(api: SlackApi, channel: string): Promise<SlackPlaceAccess> {
  let r = await probe(api, channel);
  if (r.ok) return { ok: true, joined: false };
  if (r.error !== 'not_in_channel') return refused('conversations.history', r);
  const joined = await api.call('conversations.join', { channel });
  if (!joined.ok) return refused('conversations.join', joined);
  r = await probe(api, channel);
  return r.ok ? { ok: true, joined: true } : refused('conversations.history', r);
}
