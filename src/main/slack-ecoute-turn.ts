// Écoute Slack (#1075): the ONE way a message wakes an agent — a host turn carrying it (never the human's origin), behind the Pause and
// Admission gates, resuming a Veille'd agent (`start`). A workspace is woken once per channel+ts, and `lastDeliveredTs` moves only after
// the turn started. A running turn is waited out, so all it received goes in the NEXT one. Electron-free: the host injects the gates.

import { buildSlackEcoutePrompt, type SlackEcouteItem } from '../shared/slack-ecoute.ts';
import { compareTs } from '../shared/slack-thread-prompt.ts';
import { closeSlackEcoute, listSlackEcoutes, recordSlackEcouteDelivered } from './slack-ecoute.ts';

export type SlackEcouteDelivery = 'delivered' | 'held' | 'failed';

export interface SlackEcouteTurnDeps {
  workspaceState(workspaceId: string): 'live' | 'archived' | 'gone';
  /** A fleet Pause refuses an automatic turn of this workspace. */
  paused(workspaceId: string): boolean;
  /** Admission: true = the start is held for memory and `retry` runs when its turn comes. */
  heldForMemory(workspaceId: string, retry: () => Promise<unknown>): Promise<boolean>;
  /** Start (or resume) the session and queue `text` as its next turn, automatic origin. True once that turn STARTED; false = refused or thrown away unrun. */
  start(workspaceId: string, text: string): Promise<boolean>;
  /** Identity of the turn running now, null when idle. */
  runningTurn(workspaceId: string): string | null;
  /** A wake failed (feature report). */
  onFailed(): void;
  log(line: string): void;
  /** How often a held wake is tried again (a Pause has no release callback). */
  heldRetryMs?: number;
  busyPollMs?: number;
}

const HELD_RETRY_MS = 5_000;
const BUSY_POLL_MS = 250;
const ACCEPTED_MAX = 1_000;

let deps: SlackEcouteTurnDeps | null = null;
/** `workspace:channel:ts` already in an accepted turn (two écoutes of one workspace on one message wake it once). */
const accepted = new Set<string>();
/** Deliveries of one workspace run one after the other. */
const chains = new Map<string, Promise<unknown>>();
/** Messages taken and not yet in an accepted turn, per écoute. */
const pending = new Map<string, Map<string, SlackEcouteItem>>();
const flushing = new Set<string>();
const timers = new Map<string, NodeJS.Timeout>();
const countedFailures = new Set<string>();

export function configureSlackEcouteTurn(next: SlackEcouteTurnDeps | null): void {
  deps = next;
  accepted.clear();
  chains.clear();
  pending.clear();
  flushing.clear();
  countedFailures.clear();
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
}

async function deliverNow(ecouteId: string, messages: SlackEcouteItem[]): Promise<SlackEcouteDelivery> {
  const d = deps;
  const ecoute = listSlackEcoutes().find((e) => e.id === ecouteId);
  if (!d || !ecoute) return 'failed';
  const fresh = messages.filter((m) => !(ecoute.lastDeliveredTs && compareTs(m.ts, ecoute.lastDeliveredTs) <= 0)).sort((a, b) => compareTs(a.ts, b.ts));
  if (!fresh.length) return 'delivered';
  const newest = fresh[fresh.length - 1].ts;
  const keyOf = (m: SlackEcouteItem): string => `${ecoute.workspaceId}:${ecoute.channel}:${m.ts}`;
  const toSend = fresh.filter((m) => !accepted.has(keyOf(m)));
  if (!toSend.length) {
    recordSlackEcouteDelivered(ecouteId, newest);
    return 'delivered';
  }
  if (d.workspaceState(ecoute.workspaceId) !== 'live') {
    closeSlackEcoute(ecouteId); // an archive / delete that did not close it (an older build): nothing left to wake
    return 'failed';
  }
  if (d.paused(ecoute.workspaceId)) return 'held';
  if (await d.heldForMemory(ecoute.workspaceId, () => flushWorkspace(ecoute.workspaceId))) return 'held';
  if (!listSlackEcoutes().some((e) => e.id === ecouteId)) return 'failed'; // closed while the gate was asked
  let ok = false;
  try {
    ok = await d.start(ecoute.workspaceId, buildSlackEcoutePrompt(ecoute, toSend));
  } catch (e) {
    d.log(`slack écoute ${ecouteId}: the turn was refused: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
  }
  if (!ok) {
    if (d.paused(ecoute.workspaceId)) return 'held'; // a Pause landed between the gate and the send
    const uncounted = toSend.filter((m) => !countedFailures.has(keyOf(m)));
    if (uncounted.length) d.onFailed();
    for (const m of uncounted) countedFailures.add(keyOf(m));
    return 'failed';
  }
  for (const m of toSend) accepted.add(keyOf(m));
  for (const k of accepted) {
    if (accepted.size <= ACCEPTED_MAX) break;
    accepted.delete(k);
  }
  recordSlackEcouteDelivered(ecouteId, newest);
  return 'delivered';
}

/** ONE host turn carrying `messages` (oldest first) to the écoute's workspace. */
export function deliverSlackEcoute(ecouteId: string, messages: SlackEcouteItem[]): Promise<SlackEcouteDelivery> {
  const workspaceId = listSlackEcoutes().find((e) => e.id === ecouteId)?.workspaceId;
  if (!workspaceId) return Promise.resolve('failed');
  const run = (chains.get(workspaceId) ?? Promise.resolve()).then(() => deliverNow(ecouteId, messages));
  chains.set(
    workspaceId,
    run.catch(() => {}),
  );
  return run;
}

/** Waits out the turn running NOW (not the ones after it: a busy agent must not starve the écoute). */
async function turnOver(workspaceId: string): Promise<void> {
  const at = deps?.runningTurn(workspaceId) ?? null;
  while (at !== null && deps?.runningTurn(workspaceId) === at) await new Promise<void>((r) => void setTimeout(r, deps?.busyPollMs ?? BUSY_POLL_MS));
}

async function flush(ecouteId: string): Promise<void> {
  if (flushing.has(ecouteId)) return; // the running loop picks the new message up
  flushing.add(ecouteId);
  try {
    for (;;) {
      const queue = pending.get(ecouteId);
      const workspaceId = listSlackEcoutes().find((e) => e.id === ecouteId)?.workspaceId;
      if (!workspaceId) pending.delete(ecouteId); // closed: what it had not delivered is dropped with it
      if (!queue?.size || !workspaceId) break;
      await turnOver(workspaceId);
      const batch = [...queue.values()];
      const r = await deliverSlackEcoute(ecouteId, batch);
      if (r === 'delivered') {
        for (const m of batch) queue.delete(m.ts);
        continue;
      }
      // held: try again shortly. failed: they go with the next message — one that arrived during the attempt is that next one.
      if (r === 'failed' && queue.size > batch.length) continue;
      if (r === 'held' && !timers.has(ecouteId)) {
        const t = setTimeout(() => {
          timers.delete(ecouteId);
          void flush(ecouteId);
        }, deps?.heldRetryMs ?? HELD_RETRY_MS);
        t.unref?.();
        timers.set(ecouteId, t);
      }
      break;
    }
  } catch (e) {
    deps?.log(`slack écoute ${ecouteId}: delivery failed: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
  } finally {
    flushing.delete(ecouteId);
  }
}

async function flushWorkspace(workspaceId: string): Promise<void> {
  for (const e of listSlackEcoutes(workspaceId)) await flush(e.id);
}

/** A message an écoute took: deliver it now, with whatever it still owes. */
export function wakeSlackEcoute(ecouteId: string, message: SlackEcouteItem): void {
  const queue = pending.get(ecouteId) ?? new Map<string, SlackEcouteItem>();
  queue.set(message.ts, message);
  pending.set(ecouteId, queue);
  void flush(ecouteId);
}
