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
/** Whole-channel places: the page size of the walk back to the channel's start (Slack's maximum). */
const OLDER_PAGE = 999;

/** A message as Slack's reads return it: the live event's fields, without `channel` and `type`. */
export type RawSlackMessage = Record<string, unknown> & { ts?: unknown; thread_ts?: unknown; reply_count?: unknown; latest_reply?: unknown };

async function pages(api: SlackApi, method: string, sent: Record<string, unknown>, limit = PAGE, token?: 'user', maxPages = Infinity): Promise<RawSlackMessage[]> {
  const all: RawSlackMessage[] = [];
  let cursor = '';
  for (let page = 0; page < maxPages; page++) {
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

/** #1082: what a direct conversation received since `oldest`, read with the user token. A thread reply hangs under an earlier message: the
 *  PAGE messages before the gap are looked at, no further — the rest of a private history is never read. */
export async function readPrivateSince(api: SlackApi, channel: string, oldest: string): Promise<RawSlackMessage[]> {
  const recent = await pages(api, 'conversations.history', { channel, oldest }, PAGE, 'user');
  const older = await pages(api, 'conversations.history', { channel, latest: oldest, inclusive: true }, PAGE, 'user', 1);
  const all = [...recent];
  for (const m of new Map([...recent, ...older].map((x) => [x.ts, x])).values()) {
    if (typeof m.ts !== 'string' || !answeredSince(m, oldest)) continue;
    all.push(...(await pages(api, 'conversations.replies', { channel, ts: m.ts, oldest }, PAGE, 'user')).filter((x) => x.ts !== m.ts));
  }
  return all.map(asLive);
}

/** A parent carries `thread_ts` = its own `ts` in a read, not in the live event: dropped, so both read alike. */
const asLive = (m: RawSlackMessage): RawSlackMessage => (m.thread_ts === m.ts ? { ...m, thread_ts: undefined } : m);

export async function readSlackSince(api: SlackApi, place: { channel: string; threadTs?: string; oldest: string }): Promise<RawSlackMessage[]> {
  const { channel, threadTs, oldest } = place;
  const replies = (ts: string): Promise<RawSlackMessage[]> => pages(api, 'conversations.replies', { channel, ts, oldest });
  if (threadTs) return (await replies(threadTs)).map(asLive);
  const recent = await pages(api, 'conversations.history', { channel, oldest });
  // A reply may land under a parent of any age, so the channel is walked back to its start.
  // `inclusive`: the last delivered message is itself a likely parent, and both bounds are otherwise exclusive.
  const older = await pages(api, 'conversations.history', { channel, latest: oldest, inclusive: true }, OLDER_PAGE);
  const all = [...recent];
  const parents = new Map([...recent, ...older].map((m) => [m.ts, m]));
  for (const m of parents.values()) {
    if (typeof m.ts !== 'string' || !answeredSince(m, oldest)) continue;
    all.push(...(await replies(m.ts)).filter((x) => x.ts !== m.ts));
  }
  return all.map(asLive);
}
