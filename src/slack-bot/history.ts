// Re-reading a listened place after a gap (#1077): every page since `oldest`, one call at a time, waiting what Slack asks on a 429.
// `conversations.history` lists top-level messages only, so a whole-channel place also reads the threads that were answered since.

import { compareTs } from '../shared/slack-thread-prompt.ts';
import { slackErrorText, type SlackApi } from './api.ts';

const PAGE = 200;
/** Whole-channel places: how many pages of OLDER top-level messages are searched for a thread answered during the gap. */
const OLDER_PAGES = 2;

/** A message as Slack's reads return it: the live event's fields, without `channel` and `type`. */
export type RawSlackMessage = Record<string, unknown> & { ts?: unknown; thread_ts?: unknown; reply_count?: unknown; latest_reply?: unknown };

async function pages(api: SlackApi, method: string, sent: Record<string, unknown>, maxPages = Infinity): Promise<RawSlackMessage[]> {
  const all: RawSlackMessage[] = [];
  let cursor = '';
  for (let page = 0; page < maxPages; page++) {
    const body = { ...sent, limit: PAGE, ...(cursor ? { cursor } : {}) };
    const r = await api.call(method, body, { patient: true });
    if (!r.ok || !Array.isArray(r.messages)) throw new Error(slackErrorText(method, r, body));
    all.push(...(r.messages as RawSlackMessage[]));
    cursor = String((r.response_metadata as { next_cursor?: unknown } | undefined)?.next_cursor ?? '');
    if (!cursor) break;
  }
  return all;
}

/** A parent carries `thread_ts` = its own `ts` in a read, not in the live event: dropped, so both read alike. */
const asLive = (m: RawSlackMessage): RawSlackMessage => (m.thread_ts === m.ts ? { ...m, thread_ts: undefined } : m);

export async function readSlackSince(api: SlackApi, place: { channel: string; threadTs?: string; oldest: string }): Promise<RawSlackMessage[]> {
  const { channel, threadTs, oldest } = place;
  const replies = (ts: string): Promise<RawSlackMessage[]> => pages(api, 'conversations.replies', { channel, ts, oldest });
  if (threadTs) return (await replies(threadTs)).map(asLive);
  const recent = await pages(api, 'conversations.history', { channel, oldest });
  // `inclusive`: the last delivered message is itself the parent most likely answered next, and both bounds are otherwise exclusive.
  const older = await pages(api, 'conversations.history', { channel, latest: oldest, inclusive: true }, OLDER_PAGES);
  const all = [...recent];
  for (const m of [...recent, ...older]) {
    if (typeof m.ts !== 'string' || !(Number(m.reply_count) > 0) || typeof m.latest_reply !== 'string') continue;
    if (compareTs(m.latest_reply, oldest) > 0) all.push(...(await replies(m.ts)).filter((x) => x.ts !== m.ts));
  }
  return all.map(asLive);
}
