// `orchestra watch` (#898, spec #890): every host push subscription (HOST_PUSH_SUBSCRIPTIONS) is one entry here — its IPC channel (the name `platform.broadcast` is called with)
// and how to read the workspace a push is about, for `--ws`. host-api-split.test pins the table to the host's list both ways.
import { HOST_PUSH_SUBSCRIPTIONS } from './host-api-split.ts';

/** How a push's args name the workspace(s) it is about; `null` = a fleet-wide push (never matches a `--ws` filter). */
type WsOf = (args: readonly unknown[]) => string[] | null;

const idArg0: WsOf = (a) => (typeof a[0] === 'string' ? [a[0]] : null);
const objArg0 = (key: string): WsOf => (a) => {
  const v = (a[0] as Record<string, unknown> | null | undefined)?.[key];
  return typeof v === 'string' ? [v] : null;
};
const idsArg0: WsOf = (a) => (Array.isArray(a[0]) ? (a[0] as unknown[]).filter((x): x is string => typeof x === 'string') : null);

export interface WatchSubscription {
  /** The host subscription name, as in HOST_PUSH_SUBSCRIPTIONS (`onAgentEvent`). */
  subscription: string;
  /** The CLI word (`agent-event`). */
  name: string;
  /** The channel `platform.broadcast` carries it on. */
  channel: string;
  wsOf: WsOf;
  help: string;
}

const none: WsOf = () => null;
const E = (subscription: string, channel: string, wsOf: WsOf, help: string): WatchSubscription => ({
  subscription,
  name: subscription.slice(2).replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase(),
  channel,
  wsOf,
  help,
});

export const WATCH_SUBSCRIPTIONS: readonly WatchSubscription[] = [
  E('onHumanGatesUpdate', 'human-gates:update', none, 'the open human gates changed'),
  E('onMemoryBanner', 'memoryGuard:bannerUpdate', none, 'the memory banner state changed'),
  E('onAppUpdate', 'appUpdate:update', none, 'the Orchestra update state changed'),
  E('onClaudeCodeUpdate', 'claudeCodeUpdate:update', none, 'the Claude Code update state changed'),
  E('onWatchersUpdate', 'watchers:update', none, 'the directory-watcher health changed'),
  E('onPauseOverviewUpdate', 'pause:update', none, 'the fleet pause overview changed'),
  E('onAccountLoginRequest', 'accounts:loginRequest', none, 'an account login was requested'),
  E('onSandboxControl', 'sandbox:control', none, 'the sandbox control state changed'),
  E('onVagueMarks', 'vague:update', none, 'the asleep-vague marks changed'),
  E('onSlackEcoutes', 'slack:ecoutes', none, 'the Slack écoutes or the Slack connection changed'),
  E('onHumanWaitsUpdate', 'human-waits:update', none, 'the « T\'attend » list changed'),
  E('onSelfTuneUpdate', 'selfTune:update', none, 'a self-tune run changed'),
  E('onSelfTuneOutput', 'selfTune:output', none, 'a self-tune run printed output'),
  E('onTicketsUpdate', 'tickets:update', none, 'the pinned tickets changed'),
  E('onInboxUpdate', 'inbox:update', objArg0('workspaceId'), "a workspace's inbox count changed"),
  E('onWorkspaceUpdate', 'workspace:update', objArg0('id'), 'a workspace record changed'),
  E('onWorkspaceRemoved', 'workspace:removed', idArg0, 'a workspace was removed'),
  E('onWorkspacesRemoved', 'workspaces:removed', idsArg0, 'several workspaces were removed'),
  E('onWorkspacesDeleteProgress', 'workspaces:deleteProgress', none, 'a multi-delete progressed'),
  E('onWorkspaceFocus', 'workspace:focus', idArg0, 'the window focused a workspace'),
  E('onAgentFinished', 'agent:finished', idArg0, "an agent's turn finished (running → idle)"),
  E('onAgentNeedsInput', 'agent:needs-input', idArg0, 'an agent is waiting for the human'),
  E('onAgentTool', 'agent:tool', idArg0, "an agent's active tool changed"),
  E('onAgentContext', 'agent:context', idArg0, "an agent's context size changed"),
  E('onAgentEvent', 'agent:event', idArg0, "an agent's conversation event (turn, tool, permission request…)"),
  E('onRepoSyncState', 'repo:syncState', none, 'a repo sync progressed'),
  E('onUsageUpdate', 'usage:update', none, 'the usage bars changed'),
  E('onAccountUsageUpdate', 'accounts:usageUpdate', none, "the accounts' usage changed"),
  E('onWorkspaceAccountsUpdate', 'accounts:workspaceAccounts', none, 'the workspace → account map changed'),
  E('onReposUpdate', 'repos:update', none, 'the repo list changed'),
];

const byChannel = new Map(WATCH_SUBSCRIPTIONS.map((s) => [s.channel, s]));
export function subscriptionOfChannel(channel: string): WatchSubscription | undefined {
  return byChannel.get(channel);
}

/** `all`, a CLI word (`agent-event`) or the host name (`onAgentEvent`) → entries; an unknown word is refused naming the known ones. */
export function resolveSubscriptions(words: readonly string[]): { ok: true; subs: WatchSubscription[] } | { ok: false; error: string } {
  if (!words.length) return { ok: false, error: `no subscription named — one of: all, ${WATCH_SUBSCRIPTIONS.map((s) => s.name).join(', ')}` };
  const out = new Map<string, WatchSubscription>();
  for (const w of words) {
    if (w === 'all') {
      for (const s of WATCH_SUBSCRIPTIONS) out.set(s.channel, s);
      continue;
    }
    const s = WATCH_SUBSCRIPTIONS.find((x) => x.name === w || x.subscription === w);
    if (!s) return { ok: false, error: `unknown subscription '${w}' — one of: all, ${WATCH_SUBSCRIPTIONS.map((x) => x.name).join(', ')}` };
    out.set(s.channel, s);
  }
  return { ok: true, subs: [...out.values()] };
}

/** One NDJSON line of the stream, as the host writes it and the CLI prints it. */
export interface WatchLine {
  at: number;
  sub: string;
  channel: string;
  /** The workspace the push is about (null = fleet-wide). */
  ws: string | null;
  args: unknown[];
}

/** The host's first line, once the tap is armed — `status` is the target's workspace status when `ws` was given. */
export interface WatchReadyLine {
  type: 'watch-ready';
  subscriptions: string[];
  ws: string | null;
  status: string | null;
}

/** Whether a push passes the `--ws` filter (no filter → all; a fleet-wide push never matches one). */
export function pushMatchesWs(sub: WatchSubscription, args: readonly unknown[], ws: string | null): boolean {
  if (ws === null) return true;
  return sub.wsOf(args)?.includes(ws) ?? false;
}

export function pushLine(sub: WatchSubscription, args: readonly unknown[], at: number): WatchLine {
  return { at, sub: sub.subscription, channel: sub.channel, ws: sub.wsOf(args)?.[0] ?? null, args: [...args] };
}

export const watchSubscriptionNames = (): string[] => WATCH_SUBSCRIPTIONS.map((s) => s.subscription);
export const hostPushSubscriptions = (): readonly string[] => HOST_PUSH_SUBSCRIPTIONS;
