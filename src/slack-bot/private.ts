// #1082, ADR 0017: the owner's 1:1 conversations, known and read with the USER token — reads only (api.ts refuses anything else).
// A conversation counts only when that token lists it: a colleague's direct message TO THE BOT is not one. Nothing here is logged or kept.

import { slackErrorText, type SlackApi } from './api.ts';
import { SlackReadError } from './history.ts';
import { SLACK_DM_NO_TOKEN, type SlackDmCoverage } from '../shared/slack-bot.ts';

const PAGE = 200;
const PAGES_MAX = 50;
/** Codes that say the token cannot read at all (not a hiccup): écoutes go on in channels, without direct messages. */
const TOKEN_DEAD: ReadonlySet<string> = new Set(['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive', 'missing_scope', 'no_permission', 'not_allowed_token_type', 'no_user_token']);
export const isUserTokenDead = (code: string): boolean => TOKEN_DEAD.has(code);

/** `unchecked`: a hiccup kept the token from being checked — neither covered nor not, asked again at the next use. */
export type CheckedCoverage = SlackDmCoverage & { unchecked?: true };

export interface PrivateAccess {
  /** Is the token usable, and the OWNER's? */
  coverage(): Promise<CheckedCoverage>;
  /** The token stopped working. */
  lost(code: string): void;
  /** The person of one of the owner's 1:1 conversations; undefined = not one of them. Throws `SlackReadError`. */
  peerOf(channel: string): Promise<string | undefined>;
  /** The owner's 1:1 conversations with these people. Throws `SlackReadError`. */
  conversationsWith(users: ReadonlySet<string>): Promise<{ channel: string; user: string }[]>;
}

export function createPrivateAccess(d: { api: SlackApi; userToken: boolean; ownerId: string; changed: (c: SlackDmCoverage) => Promise<unknown> }): PrivateAccess {
  let settled: SlackDmCoverage | undefined = d.userToken ? undefined : { covered: false, reason: SLACK_DM_NO_TOKEN };
  let peers = new Map<string, string>();

  const settle = async (c: SlackDmCoverage): Promise<SlackDmCoverage> => {
    settled = c;
    await d.changed(c);
    return c;
  };

  async function refresh(patient: boolean): Promise<void> {
    const next = new Map<string, string>();
    let cursor = '';
    for (let page = 0; page < PAGES_MAX; page++) {
      const sent = { types: 'im', limit: PAGE, ...(cursor ? { cursor } : {}) };
      const r = await d.api.call('conversations.list', sent, { token: 'user', patient });
      if (!r.ok || !Array.isArray(r.channels)) throw new SlackReadError(String(r.error ?? 'no channels'), slackErrorText('conversations.list', r, sent));
      for (const c of r.channels as { id?: unknown; user?: unknown }[]) if (typeof c.id === 'string' && typeof c.user === 'string') next.set(c.id, c.user);
      cursor = String((r.response_metadata as { next_cursor?: unknown } | undefined)?.next_cursor ?? '');
      if (!cursor) break;
    }
    peers = next;
  }

  return {
    async coverage() {
      if (settled) return settled;
      const r = await d.api.call('auth.test', {}, { token: 'user' });
      if (!r.ok) {
        const code = String(r.error ?? 'failed');
        return isUserTokenDead(code) ? settle({ covered: false, reason: `the user token was refused: ${code}` }) : { covered: false, unchecked: true, reason: `the user token could not be checked yet: ${code}` };
      }
      // Someone else's token would read someone else's conversations.
      return settle(r.user_id === d.ownerId ? { covered: true } : { covered: false, reason: 'the user token belongs to another Slack user than the owner' });
    },
    lost(code) {
      void settle({ covered: false, reason: `the user token was refused: ${code}` });
    },
    async peerOf(channel) {
      if (!peers.has(channel)) await refresh(false);
      return peers.get(channel);
    },
    async conversationsWith(users) {
      await refresh(true);
      return [...peers].filter(([, user]) => users.has(user)).map(([channel, user]) => ({ channel, user }));
    },
  };
}
