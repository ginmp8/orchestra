// #1139 — the sender of the waits: it holds each pending message until `decideWaitSend` allows it, then sends oldest first,
// one at a time. Its sources list what is still open and unsent (a settled wait simply stops being listed: nothing is sent).
// Looked at again on every poke (focus change, new wait, settings) and at least every `tickMs`: a computer that slept through
// the end of the quiet hours sends at the first tick after it wakes. Electron-free.

import { decideWaitSend, type WaitSendSettings } from '../shared/wait-send-rule.ts';

export interface PendingSend {
  /** Unique across sources: one id is sent once while it stays listed. */
  id: string;
  wsId: string;
  openedAt: number;
  /** False = it cannot be sent right now (Slack is down): kept, and its « left at » still followed. */
  canSend?(): boolean;
  send(): unknown;
}

export interface WaitSenderPorts {
  /** The human has this workspace in front of him (client focused and that workspace open). */
  isSeen(wsId: string): boolean;
  settings(): WaitSendSettings;
  now(): number;
  /** True while nobody can say what is in front of the human (an app attached that has not said yet): nothing is sent. */
  unsure?(): boolean;
  /** Workspaces with an open wait, listed or not: their « left at » is followed. */
  follow?(): string[];
  log?(line: string): void;
  tickMs?: number;
  /** A wait older than the sender (daemon restart) waits this long, so the app has time to say what is in front of the human. */
  startupGraceMs?: number;
}

export const WAIT_SEND_TICK_MS = 10_000;
export const WAIT_SEND_STARTUP_GRACE_MS = 15_000;

export interface WaitSender {
  addSource(list: () => PendingSend[]): void;
  /** Something changed (focus, open set, settings): note who was left right now, then look at what is due. */
  poke(): void;
  /** A send that did not happen: the same id may be listed and sent again. */
  forget(id: string): void;
  /** Would the rule still send this listed id now? For a send that awaited something, or tries again. */
  allows(id: string): boolean;
  /** Look now; resolves once nothing more is due. */
  evaluate(): Promise<void>;
  stop(): void;
}

export function createWaitSender(ports: WaitSenderPorts): WaitSender {
  const tickMs = ports.tickMs ?? WAIT_SEND_TICK_MS;
  const graceMs = ports.startupGraceMs ?? WAIT_SEND_STARTUP_GRACE_MS;
  const startedAt = ports.now();
  const sources: (() => PendingSend[])[] = [];
  const listed = new Map<string, { wsId: string; openedAt: number }>();
  /** Per workspace, never dropped: an item unlisted between two tries must not lose when he left. */
  const visits = new Map<string, { seen: boolean; leftAt?: number }>();
  const sent = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> | null = null;
  let again = false;
  let stopped = false;

  const say = (what: string, e: unknown): void => ports.log?.(`wait send: ${what}: ${e instanceof Error ? e.message : String(e)}`);

  /** The open unsent waits, oldest first, with « who was just left » noted. */
  function look(): PendingSend[] {
    const list: PendingSend[] = [];
    let whole = true;
    for (const source of sources) {
      try {
        list.push(...source());
      } catch (e) {
        whole = false;
        say('a source failed', e);
      }
    }
    let followed: string[] = [];
    try {
      followed = ports.follow?.() ?? [];
    } catch (e) {
      say('the workspaces to follow', e);
    }
    for (const wsId of new Set([...visits.keys(), ...followed, ...list.map((i) => i.wsId)])) visit(wsId);
    for (const item of list) listed.set(item.id, { wsId: item.wsId, openedAt: item.openedAt });
    if (whole) {
      const now = new Set(list.map((i) => i.id));
      for (const id of listed.keys()) if (!now.has(id)) listed.delete(id);
      for (const id of sent) if (!now.has(id)) sent.delete(id);
    }
    return list.sort((a, b) => a.openedAt - b.openedAt);
  }

  function visit(wsId: string): { seen: boolean; leftAt?: number } {
    const seen = ports.isSeen(wsId);
    let v = visits.get(wsId);
    if (!v) visits.set(wsId, (v = { seen }));
    else {
      if (v.seen && !seen) v.leftAt = ports.now();
      v.seen = seen;
    }
    return v;
  }

  const decide = (w: { wsId: string; openedAt: number }) => {
    const v = visit(w.wsId);
    return decideWaitSend({ now: ports.now(), openedAt: w.openedAt, leftAt: v.leftAt, seen: v.seen, settings: ports.settings() });
  };

  function arm(at: number): void {
    if (timer) clearTimeout(timer);
    timer = null;
    if (stopped) return;
    timer = setTimeout(() => void evaluate(), Math.min(tickMs, Math.max(50, at - ports.now())));
    timer.unref?.();
  }

  async function pass(): Promise<void> {
    /** One try per id and per pass: a send that throws is tried again at the next tick, never in a loop. */
    const tried = new Set<string>();
    for (;;) {
      if (stopped) return;
      if (ports.unsure?.()) {
        look();
        return arm(Infinity);
      }
      let wake = Infinity;
      let next: PendingSend | undefined;
      for (const item of look()) {
        if (sent.has(item.id) || tried.has(item.id) || item.canSend?.() === false) continue;
        const now = ports.now();
        if (item.openedAt < startedAt && now < startedAt + graceMs) {
          wake = Math.min(wake, startedAt + graceMs);
          continue;
        }
        const d = decide(item);
        if (d.send) {
          next = item;
          break;
        }
        if (d.notBefore !== undefined) wake = Math.min(wake, d.notBefore);
      }
      if (!next) return arm(wake);
      tried.add(next.id);
      sent.add(next.id);
      try {
        await next.send(); // a send that awaits before posting asks `allows` again
      } catch (e) {
        sent.delete(next.id);
        say(`${next.id} not sent`, e);
      }
    }
  }

  function evaluate(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await pass();
        } while (again && !stopped);
      } catch (e) {
        say('evaluation failed', e);
        arm(Infinity);
      } finally {
        running = null;
      }
    })();
    return running;
  }

  return {
    addSource(list) {
      sources.push(list);
      arm(Infinity);
    },
    poke() {
      if (stopped) return;
      look(); // synchronous: the leaving is dated now, and a wait that opens in front of the human is noted as seen
      arm(ports.now());
    },
    forget(id) {
      sent.delete(id);
    },
    allows(id) {
      const w = listed.get(id);
      if (!w || stopped || ports.unsure?.()) return false;
      return decide(w).send;
    },
    evaluate,
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
