// Écoute Slack (#1075): the host side of `orchestra slack open | list | close`, hooks-socket route `/slackListen`. Identity is the
// host-resolved caller (`{id, key}` checked against the session-key registry): an agent opens, lists and closes ITS OWN écoutes only.
// This is the ONE path that records an écoute — it resolves the awaited people and refuses when the bot cannot read the place.
// Electron-free: the Slack calls are the Slack process's (`check-thread`, `list-users`), injected by `slack-host.ts`.

import { brokeFlag } from '../shared/feature-report.ts';
import { parseSlackThreadLink, resolveSlackAwaited, type SlackDirectoryUser, type SlackEcoute } from '../shared/slack-ecoute.ts';
import { closeSlackEcoute, listSlackEcoutes, openSlackEcoute } from './slack-ecoute.ts';

export type SlackListenCode = 'unregistered' | 'superseded' | 'unknown-workspace' | 'unavailable' | 'bad-request' | 'refused';
export type SlackListenReply = { ok: true; text: string; ecoute?: SlackEcoute; ecoutes?: SlackEcoute[] } | { ok: false; code: SlackListenCode; error: string; failed?: true };

export interface SlackThreadCheck {
  /** Slack's error code when the thread could not be read; absent = readable. */
  error?: string;
  team?: string;
  botUserId?: string;
}

export interface SlackListenDeps {
  verify(id: string, key: string): 'ok' | 'superseded' | 'unregistered';
  isLiveWorkspace(id: string): boolean;
  /** The bot slack as Settings shows it. */
  bot(): { state: 'off' | 'connected' | 'disconnected'; reason?: string };
  ownerId(): string;
  /** Can the bot read this thread? Rejects when the Slack process does not answer. */
  checkThread(channel: string, threadTs: string): Promise<SlackThreadCheck>;
  listUsers(): Promise<SlackDirectoryUser[]>;
}

const describe = (e: SlackEcoute): string => `${e.id}  awaiting ${e.awaited.map((a) => `${a.name} (${a.id})`).join(', ')}  in ${e.link}  since ${new Date(e.openedAt).toISOString().replace(/\.\d{3}Z$/, 'Z')}`;

function readRefusal(code: string): string {
  if (code === 'not_in_channel' || code === 'channel_not_found') return 'the bot is not in that channel — invite it there (/invite @Orchestra), then open again';
  if (code === 'thread_not_found' || code === 'message_not_found') return 'Slack has no such thread — check the link';
  if (code.startsWith('missing_scope')) return `the bot's Slack app lacks a permission to read that place (${code}) — update the app from the manifest and reinstall it`;
  return `the bot could not read that thread: ${code}`;
}

export async function slackListenReply(msg: Record<string, unknown>, deps: SlackListenDeps): Promise<SlackListenReply> {
  const id = typeof msg.id === 'string' ? msg.id.trim() : '';
  const key = typeof msg.key === 'string' ? msg.key.trim() : '';
  if (!id || !key) return { ok: false, code: 'unregistered', error: "orchestra slack open/list/close needs a live Orchestra session (no session key in this shell) — run it from the agent's own terminal" };
  const verdict = deps.verify(id, key);
  if (verdict === 'superseded') return { ok: false, code: 'superseded', error: 'this session was replaced by a newer one for the same workspace' };
  if (verdict !== 'ok') return { ok: false, code: 'unregistered', error: 'the host cannot vouch for this session — restart the workspace session' };
  if (!deps.isLiveWorkspace(id)) return { ok: false, code: 'unknown-workspace', error: `unknown or archived workspace ${id}` };

  if (msg.action === 'list') {
    const mine = listSlackEcoutes(id);
    return { ok: true, ecoutes: mine, text: mine.length ? mine.map(describe).join('\n') : 'no open écoute' };
  }
  if (msg.action === 'close') {
    const ecouteId = typeof msg.ecouteId === 'string' ? msg.ecouteId.trim() : '';
    // Only its own: another workspace's id reads like an unknown one.
    if (!listSlackEcoutes(id).some((e) => e.id === ecouteId) || !closeSlackEcoute(ecouteId)) {
      return { ok: false, code: 'refused', error: `you have no open écoute « ${ecouteId} » — see \`orchestra slack list\`` };
    }
    return { ok: true, text: `closed ${ecouteId}` };
  }
  if (msg.action !== 'open') return { ok: false, code: 'bad-request', error: 'action must be open, list or close' };

  const link = typeof msg.link === 'string' ? msg.link.trim() : '';
  const parsed = parseSlackThreadLink(link);
  if (!parsed.ok) return { ok: false, code: 'bad-request', error: parsed.error };
  const queries = Array.isArray(msg.awaited) ? msg.awaited.filter((x): x is string => typeof x === 'string' && !!x.trim()) : [];
  if (!queries.length) return { ok: false, code: 'bad-request', error: 'name at least one awaited person (--await <Slack id or name>) — an écoute with nobody to await would wake for no one' };
  const bot = deps.bot();
  const owner = deps.ownerId();
  if (bot.state === 'off' || !owner) return { ok: false, code: 'unavailable', error: 'the bot slack is off in this Orchestra (Settings > Bot Slack) — nothing was recorded' };
  if (bot.state !== 'connected') return { ok: false, code: 'unavailable', error: `the bot slack is disconnected${bot.reason ? ` (${bot.reason})` : ''} — nothing was recorded` };
  const { channel, threadTs } = parsed.place;
  let check: SlackThreadCheck;
  let users: SlackDirectoryUser[];
  try {
    check = await deps.checkThread(channel, threadTs);
    if (check.error) return { ok: false, code: 'refused', error: `${readRefusal(check.error)} — nothing was recorded` };
    users = await deps.listUsers();
  } catch (e) {
    return { ok: false, code: 'unavailable', error: `Slack could not be read: ${e instanceof Error ? e.message : String(e)} — nothing was recorded`, ...brokeFlag(e) };
  }
  if (!check.team) return { ok: false, code: 'unavailable', error: 'Slack did not say which team this is — nothing was recorded', failed: true };
  const who = resolveSlackAwaited(queries, users, { ownerId: owner, ...(check.botUserId ? { botUserId: check.botUserId } : {}) });
  if (!who.ok) return { ok: false, code: 'refused', error: who.error };
  // The session may have been archived while Slack answered.
  if (!deps.isLiveWorkspace(id)) return { ok: false, code: 'unknown-workspace', error: `unknown or archived workspace ${id}` };
  const ecoute = openSlackEcoute({ workspaceId: id, team: check.team, channel, threadTs, awaited: who.awaited, link });
  return {
    ok: true,
    ecoute,
    text: `listening ${describe(ecoute)}\nEach of their messages there wakes you — do not poll or wait. Close it with \`orchestra slack close ${ecoute.id}\`.`,
  };
}

let deps: SlackListenDeps | undefined;
/** The Slack host registers the real seam at boot. */
export function setSlackListenDeps(d: SlackListenDeps | undefined): void {
  deps = d;
}

export async function dispatchSlackListenRequest(msg: Record<string, unknown>): Promise<SlackListenReply> {
  if (!deps) return { ok: false, code: 'unavailable', error: 'the Slack bot is not running in this Orchestra' };
  return slackListenReply(msg, deps);
}
