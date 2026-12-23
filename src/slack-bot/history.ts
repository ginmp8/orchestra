// Re-reading a listened place after a gap (#1077): every page since `oldest`, one call at a time, waiting what Slack asks on a 429.
// `conversations.history` lists top-level messages only, so a whole-channel place also reads the threads that were answered since.

import type { SlackHistoryMessage } from '../shared/slack-ecoute-catchup.ts';
import { compareSlackTs } from '../shared/slack-ecoute-catchup.ts';
import { sharedTextOf } from '../shared/slack-thread-prompt.ts';
import { slackErrorText, type SlackApi } from './api.ts';

const PAGE = 200;
/** Whole-channel places: how many pages of OLDER top-level messages are searched for a thread answered during the gap. */
const OLDER_PAGES = 2;
/** Subtypes that are a real message; edits, joins, deletions … are not. */
const SPOKEN = new Set(['bot_message', 'thread_broadcast', 'file_share']);

interface RawMessage {
  ts?: unknown;
  user?: unknown;
  bot_id?: unknown;
  subtype?: unknown;
  thread_ts?: unknown;
  text?: unknown;
  attachments?: unknown;
  reply_count?: unknown;
  latest_reply?: unknown;
}

async function pages(api: SlackApi, method: string, sent: Record<string, unknown>, maxPages = Infinity): Promise<RawMessage[]> {
  const all: RawMessage[] = [];
  let cursor = '';
  for (let page = 0; page < maxPages; page++) {
    const body = { ...sent, limit: PAGE, ...(cursor ? { cursor } : {}) };
    const r = await api.call(method, body, { patient: true });
    if (!r.ok || !Array.isArray(r.messages)) throw new Error(slackErrorText(method, r, body));
    all.push(...(r.messages as RawMessage[]));
    cursor = String((r.response_metadata as { next_cursor?: unknown } | undefined)?.next_cursor ?? '');
    if (!cursor) break;
  }
  return all;
}

function spoken(raw: RawMessage[]): SlackHistoryMessage[] {
  const out: SlackHistoryMessage[] = [];
  for (const m of raw) {
    const user = typeof m.user === 'string' ? m.user : typeof m.bot_id === 'string' ? m.bot_id : '';
    if (typeof m.ts !== 'string' || !user || (typeof m.subtype === 'string' && !SPOKEN.has(m.subtype))) continue;
    const shared = sharedTextOf(m);
    const text = [typeof m.text === 'string' ? m.text : '', shared].filter(Boolean).join('\n');
    const threadTs = typeof m.thread_ts === 'string' && m.thread_ts !== m.ts ? m.thread_ts : undefined;
    out.push({ ts: m.ts, user, ...(threadTs ? { threadTs } : {}), text });
  }
  return out;
}

export async function readSlackSince(api: SlackApi, place: { channel: string; threadTs?: string; oldest: string }): Promise<SlackHistoryMessage[]> {
  const { channel, threadTs, oldest } = place;
  const replies = (ts: string): Promise<RawMessage[]> => pages(api, 'conversations.replies', { channel, ts, oldest });
  if (threadTs) return spoken(await replies(threadTs));
  const recent = await pages(api, 'conversations.history', { channel, oldest });
  // `inclusive`: the last delivered message is itself the parent most likely answered next, and both bounds are otherwise exclusive.
  const older = await pages(api, 'conversations.history', { channel, latest: oldest, inclusive: true }, OLDER_PAGES);
  const all = [...recent];
  for (const m of [...recent, ...older]) {
    if (typeof m.ts !== 'string' || !(Number(m.reply_count) > 0) || typeof m.latest_reply !== 'string') continue;
    if (compareSlackTs(m.latest_reply, oldest) > 0) all.push(...(await replies(m.ts)).filter((x) => x.ts !== m.ts));
  }
  return spoken(all);
}
