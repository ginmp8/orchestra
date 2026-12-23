// Écoute Slack catch-up (#1077): whatever happens between a colleague's message and the agent, the agent ends up woken once.
// One lane per écoute, for the messages read again after a gap AND the live ones: everything owed goes out oldest first in ONE turn
// through `deliverSlackEcoute` (which alone holds the gates and records `lastDeliveredTs`). A turn not accepted stays owed and is retried.
// Electron-free: the store, the delivery, the Pause check and the Slack reads are injected.

import { catchupOldest, pendingSlackMessages, type SlackHistoryMessage } from '../shared/slack-ecoute-catchup.ts';
import { matchSlackEcoutes, type SlackEcoute, type SlackEcouteItem, type SlackEcouteMessage } from '../shared/slack-ecoute.ts';

export interface SlackEcouteCatchupDeps {
  /** The OPEN écoutes (`listSlackEcoutes`). */
  list: () => SlackEcoute[];
  /** `deliverSlackEcoute`. */
  deliver: (ecouteId: string, messages: SlackEcouteItem[]) => Promise<'delivered' | 'held' | 'failed'>;
  /** The Slack process's history read (`read-since`): every page since `oldest`. */
  read: (place: { channel: string; threadTs?: string; oldest: string }) => Promise<{ messages: SlackHistoryMessage[]; botUserId?: string }>;
  ownerId: () => string;
  /** The workspace cannot be woken now (fleet Pause): nothing is read or delivered, a local check repeats until it lifts. */
  blocked?: (workspaceId: string) => boolean;
  info?: (line: string) => void;
  /** Test seam: the wait while blocked, and the first / longest wait after a turn or a read that did not go through. */
  delays?: { blockedMs?: number; retryMs?: number; maxRetryMs?: number };
}

export interface SlackEcouteCatchup {
  /** The Slack socket (re)connected: every listened place is read again from the last delivered message. */
  connected(): void;
  /** A live message of a listened place. True when an écoute took it. */
  live(message: SlackEcouteMessage): boolean;
  stop(): void;
}

interface Lane {
  /** Owed messages by ts, live or read again. */
  owed: Map<string, SlackHistoryMessage>;
  /** A gap may hide messages: read the history before the next turn. */
  stale: boolean;
  running: boolean;
  timer?: NodeJS.Timeout;
  failures: number;
}

export function slackEcouteItem(ecoute: SlackEcoute, m: SlackHistoryMessage): SlackEcouteItem {
  return {
    ts: m.ts,
    user: m.user,
    author: ecoute.awaited.find((a) => a.id === m.user)?.name ?? m.user,
    place: ecoute.threadTs ? `thread in ${ecoute.channel}` : `channel ${ecoute.channel}`,
    text: m.text,
  };
}

export function createSlackEcouteCatchup(d: SlackEcouteCatchupDeps): SlackEcouteCatchup {
  const blockedMs = d.delays?.blockedMs ?? 5_000;
  const retryMs = d.delays?.retryMs ?? 5_000;
  const maxRetryMs = d.delays?.maxRetryMs ?? 60_000;
  const lanes = new Map<string, Lane>();
  let botUserId: string | undefined;
  let stopped = false;
  let reading: Promise<unknown> = Promise.resolve(); // one history read at a time: Slack's rate limit is per method, not per écoute

  const laneOf = (id: string): Lane => {
    let l = lanes.get(id);
    if (!l) lanes.set(id, (l = { owed: new Map(), stale: false, running: false, failures: 0 }));
    return l;
  };
  const wakes = (e: SlackEcoute, m: SlackHistoryMessage): boolean =>
    matchSlackEcoutes({ team: e.team, channel: e.channel, ...m }, [e], { ownerId: d.ownerId(), botUserId }).length > 0;

  function later(id: string, lane: Lane, ms: number): void {
    lane.timer = setTimeout(() => void pump(id), ms);
    lane.timer.unref?.();
  }
  const backoff = (lane: Lane, max = maxRetryMs): number => Math.min(retryMs * 2 ** lane.failures++, max);

  async function pump(id: string): Promise<void> {
    const lane = laneOf(id);
    if (lane.running || stopped) return; // the running pass sees what was just added
    clearTimeout(lane.timer);
    lane.running = true;
    try {
      while (!stopped) {
        const e = d.list().find((x) => x.id === id);
        if (!e) return void lanes.delete(id); // closed: nothing is owed to it
        if (!lane.stale && !lane.owed.size) return;
        if (d.blocked?.(e.workspaceId)) return later(id, lane, blockedMs);
        if (lane.stale) {
          lane.stale = false; // before the read: a reconnection during it asks for one more
          try {
            const read = reading.then(() => d.read({ channel: e.channel, ...(e.threadTs ? { threadTs: e.threadTs } : {}), oldest: catchupOldest(e) }));
            reading = read.catch(() => {});
            const r = await read;
            botUserId = r.botUserId ?? botUserId;
            for (const m of r.messages) if (wakes(e, m)) lane.owed.set(m.ts, m);
          } catch (err) {
            lane.stale = true;
            d.info?.(`écoute ${id}: read failed: ${err instanceof Error ? err.message : String(err)}`);
            return later(id, lane, backoff(lane));
          }
          continue; // closed or paused during the read is seen again before the turn
        }
        const batch = pendingSlackMessages(lane.owed.values(), catchupOldest(e));
        if (!batch.length) {
          lane.owed.clear();
          continue;
        }
        const outcome = await d.deliver(id, batch.map((m) => slackEcouteItem(e, m))).catch(() => 'failed' as const);
        // A `failed` start leaves an error row in the agent's view each time: it slows down ten times further than a `held` one.
        if (outcome !== 'delivered') return later(id, lane, backoff(lane, outcome === 'failed' ? maxRetryMs * 10 : maxRetryMs));
        lane.failures = 0;
        for (const m of batch) lane.owed.delete(m.ts);
      }
    } finally {
      lane.running = false;
    }
  }

  return {
    connected() {
      stopped = false;
      for (const e of d.list()) {
        const lane = laneOf(e.id);
        lane.stale = true; // synchronously, so a live message right after joins the read's turn instead of overtaking it
        lane.failures = 0;
        void pump(e.id);
      }
    },
    live(message) {
      const took = matchSlackEcoutes(message, d.list(), { ownerId: d.ownerId(), botUserId });
      for (const e of took) {
        laneOf(e.id).owed.set(message.ts, { ts: message.ts, user: message.user, ...(message.threadTs ? { threadTs: message.threadTs } : {}), text: message.text });
        void pump(e.id);
      }
      return took.length > 0;
    },
    stop() {
      stopped = true;
      for (const l of lanes.values()) clearTimeout(l.timer); // the lanes stay: a pass still in flight must not get a twin
    },
  };
}
