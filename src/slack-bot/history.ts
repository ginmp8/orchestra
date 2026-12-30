// Re-reading a listened place after a gap (#1077): every page since `oldest`, one call at a time, waiting what Slack asks on a 429.
// `conversations.history` lists top-level messages only, so a whole-channel place also reads the threads that were answered since.

import { compareTs } from '../shared/slack-thread-prompt.ts';
import { slackErrorText, type SlackApi } from './api.ts';

export class SlackReadError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const PAGE = 200;
/** The page size of the walk back to a conversation's start (Slack's maximum). */
const OLDER_PAGE = 999;

/** A message as Slack's reads return it: the live event's fields, without `channel` and `type`. */
export type RawSlackMessage = Record<string, unknown> & { ts?: unknown; thread_ts?: unknown; reply_count?: unknown; latest_reply?: unknown };

async function pages(api: SlackApi, method: string, sent: Record<string, unknown>, limit = PAGE, token?: 'user'): Promise<RawSlackMessage[]> {
  const all: RawSlackMessage[] = [];
  let cursor = '';
  for (;;) {
    const body = { ...sent, limit, ...(cursor ? { cursor } : {}) };
    const r = await api.call(method, body, { patient: true, ...(token ? { token } : {}) });
    if (!r.ok || !Array.isArray(r.messages)) throw new SlackReadError(String(r.error ?? 'no messages'), slackErrorText(method, r, body));
    all.push(...(r.messages as RawSlackMessage[]));
    cursor = String((r.response_metadata as { next_cursor?: unknown } | undefined)?.next_cursor ?? '');
    if (!cursor) break;
  }
  return all;
}

const answeredSince = (m: RawSlackMessage, oldest: string): boolean => Number(m.reply_count) > 0 && typeof m.latest_reply === 'string' && compareTs(m.latest_reply, oldest) > 0;

/** A parent carries `thread_ts` = its own `ts` in a read, not in the live event: dropped, so both read alike. */
const asLive = (m: RawSlackMessage): RawSlackMessage => (m.thread_ts === m.ts ? { ...m, thread_ts: undefined } : m);

export async function readSlackSince(api: SlackApi, place: { channel: string; threadTs?: string; oldest: string }): Promise<RawSlackMessage[]> {
  const { channel, threadTs, oldest } = place;
  if (threadTs) return (await pages(api, 'conversations.replies', { channel, ts: threadTs, oldest })).map(asLive);
  return conversationSince(api, channel, oldest);
}

/** An écoute opened by a mention: its threads WHOLE (who is in them is read from it), and the channel's top level from `oldest` until
 *  `besideS` seconds after their last message. A thread deleted from Slack reads as empty. */
export async function readThreadsAndBeside(api: SlackApi, place: { channel: string; threads: string[]; oldest: string; besideS: number }): Promise<RawSlackMessage[]> {
  const { channel, threads, oldest, besideS } = place;
  const all = new Map<unknown, RawSlackMessage>();
  for (const ts of threads) {
    try {
      for (const m of await pages(api, 'conversations.replies', { channel, ts })) all.set(m.ts, m);
    } catch (e) {
      if (!(e instanceof SlackReadError && e.code === 'thread_not_found')) throw e;
    }
  }
  const last = Math.max(0, ...[...all.keys()].map(Number));
  const until = (last + besideS).toFixed(6);
  if (last && compareTs(until, oldest) > 0) for (const m of await pages(api, 'conversations.history', { channel, oldest, latest: until })) if (!all.has(m.ts)) all.set(m.ts, m);
  return [...all.values()].map(asLive);
}

/** #1082: what a direct conversation received since `oldest`, read with the user token; only what was written since then comes out. */
export const readPrivateSince = (api: SlackApi, channel: string, oldest: string): Promise<RawSlackMessage[]> => conversationSince(api, channel, oldest, 'user');

async function conversationSince(api: SlackApi, channel: string, oldest: string, token?: 'user'): Promise<RawSlackMessage[]> {
  const recent = await pages(api, 'conversations.history', { channel, oldest }, PAGE, token);
  // A reply may land under a parent of any age, so the conversation is walked back to its start.
  // `inclusive`: the last delivered message is itself a likely parent, and both bounds are otherwise exclusive.
  const older = await pages(api, 'conversations.history', { channel, latest: oldest, inclusive: true }, OLDER_PAGE, token);
  const all = [...recent];
  const parents = new Map([...recent, ...older].map((m) => [m.ts, m]));
  for (const m of parents.values()) {
    if (typeof m.ts !== 'string' || !answeredSince(m, oldest)) continue;
    all.push(...(await pages(api, 'conversations.replies', { channel, ts: m.ts, oldest }, PAGE, token)).filter((x) => x.ts !== m.ts));
  }
  return all.map(asLive);
}
