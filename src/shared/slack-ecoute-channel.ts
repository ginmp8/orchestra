// Écoute Slack of a whole channel (#1076): the pure half. Electron-free, I/O-free.

import { sharedTextOf } from './slack-thread-prompt.ts';

export type SlackPlaceAccess = { ok: true; joined: boolean } | { ok: false; error: string };

export const SLACK_INVITE_COMMAND = '/invite @Orchestra';

/** Why the bot cannot hear a channel, in words the agent can relay: the invitation to type, or the permission the app lacks. */
export function slackPlaceRefusal(method: string, r: { error?: string; needed?: unknown }): { ok: false; error: string } {
  const code = String(r.error ?? 'failed');
  if (code === 'missing_scope') {
    const needed = typeof r.needed === 'string' && r.needed ? `\`${r.needed}\`` : `a permission for ${method}`;
    return { ok: false, error: `the Slack app lacks ${needed} — update it from docs/slack/app-manifest.json and reinstall it (scripts/slack-bot-wizard.sh), then run the command again` };
  }
  // A private channel the bot is not in is invisible to it (`channel_not_found`), and cannot be joined.
  if (code === 'channel_not_found' || code === 'method_not_supported_for_channel_type' || code === 'not_in_channel') {
    return { ok: false, error: `the bot is not in that channel and cannot join it (a private channel needs an invitation) — ask the owner to type \`${SLACK_INVITE_COMMAND}\` in the channel, then run the command again` };
  }
  if (code === 'is_archived') return { ok: false, error: 'that channel is archived: nothing can be heard there' };
  return { ok: false, error: `Slack refused ${method}: ${code}` };
}

/** What `/slack/ecoute` carries (frozen by #1075): a message of a listened place. `user` is the bot's own id for a bot that has no user. */
export interface SlackHeardMessage {
  team: string;
  channel: string;
  ts: string;
  threadTs?: string;
  user: string;
  text: string;
}

/** Message subtypes that are someone SPEAKING. Everything else (edits, deletions, joins, topic changes…) wakes nothing. */
const SPOKEN = new Set([undefined, 'bot_message', 'thread_broadcast', 'file_share', 'me_message']);

/** Every string Slack renders inside blocks / attachments, in order (the fallback when there is no `text`). */
function wordsOf(node: unknown, depth = 0): string[] {
  if (depth > 8 || !node || typeof node !== 'object') return [];
  return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) =>
    typeof v === 'string' ? (/^(text|pretext|title|value|fallback)$/.test(k) && v.trim() ? [v.trim()] : []) : wordsOf(v, depth + 1),
  );
}

/** A Socket Mode payload → a message an écoute may hear: a channel or group `message`, top level or threaded, a person's or a bot's,
 *  with or without a mention. A direct message is never one. */
export function slackHeardMessageFrom(payload: unknown): SlackHeardMessage | null {
  const p = payload as { team_id?: unknown; event?: Record<string, unknown> } | null;
  const e = p?.event;
  if (!e || typeof e !== 'object' || e.type !== 'message' || e.channel_type === 'im') return null;
  if (!SPOKEN.has(e.subtype as string | undefined)) return null;
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  const team = str(p?.team_id) ?? str(e.team);
  const channel = str(e.channel);
  const ts = str(e.ts);
  // An incoming webhook has no user, only its bot id.
  const user = str(e.user) ?? str(e.bot_id);
  if (!team || !channel || !user || !ts) return null;
  const threadTs = str(e.thread_ts);
  // A bot often says everything in an attachment or in blocks and leaves `text` empty.
  const text = [str(e.text), sharedTextOf(e)].filter(Boolean).join('\n') || wordsOf([e.blocks, e.attachments]).join('\n');
  return { team, channel, ts, ...(threadTs ? { threadTs } : {}), user, text };
}
