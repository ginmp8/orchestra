// #1048 — the open windows of the mécanismes' firings, in memory. The firing sites and the observation points import THIS file only (no store, no
// better-sqlite3): with no recorder installed (CLI, rigs, tests of the sites) every call is a no-op. main/feature-mechanisms.ts installs it on the host.

import { MECHANISMS, expire, newWatch, observe, type FiringOutcome, type MechanismKind, type Observation, type WatchSpec, type WatchState } from '../shared/feature-effects.ts';

export interface FiringHandle {
  /** Settle the effect; only the first settle counts. Never throws. */
  settle(outcome: FiringOutcome): void;
}
export type FiringRecorder = (kind: MechanismKind, at: number) => FiringHandle;

interface Watch {
  state: WatchState;
  handle: FiringHandle | null;
  /** Decided before the firing was confirmed. */
  decided: FiringOutcome | null;
}

let recorder: FiringRecorder | null = null;
let clock: () => number = Date.now;
const watches = new Set<Watch>();

export function installFiringRecorder(fn: FiringRecorder | null, now: () => number = Date.now): void {
  recorder = fn;
  clock = now;
  watches.clear();
}

export interface ArmedFiring {
  /** The mécanisme did fire: count it, and judge it on what was observed since it was armed (`known` = already decided). */
  fired(known?: FiringOutcome): void;
  /** It did not: nothing is counted. */
  drop(): void;
}

/** Arm BEFORE the await that fires (a woken agent's turn can start before the delivery resolves). */
export function armMechanism(kind: MechanismKind, spec: WatchSpec = {}): ArmedFiring {
  const record = recorder;
  if (!record) return { fired: () => {}, drop: () => {} };
  const at = clock();
  const w: Watch = { state: newWatch(MECHANISMS[kind].rule, at, spec), handle: null, decided: null };
  watches.add(w);
  return {
    fired: (known) => {
      if (w.handle || !watches.has(w)) return;
      if (known) w.decided = known;
      w.handle = record(kind, at);
      if (w.state.rule === 'none') w.decided = 'unknown'; // a filet de sécurité has no effect to judge
      if (w.decided) close(w, w.decided);
    },
    drop: () => {
      if (!w.handle) watches.delete(w);
    },
  };
}

/** Count a firing that already happened. */
export function mechanismFired(kind: MechanismKind, spec: WatchSpec = {}): void {
  armMechanism(kind, spec).fired();
}

function close(w: Watch, outcome: FiringOutcome): void {
  if (!w.handle) {
    w.decided = outcome;
    return;
  }
  watches.delete(w);
  w.handle.settle(outcome);
}

function feed(o: Observation): void {
  for (const w of watches) {
    if (w.decided) continue;
    const outcome = observe(w.state, o);
    if (outcome) close(w, outcome);
  }
}

export const noteTurnStart = (ws: string): void => feed({ t: 'turn-start', ws });
export const noteAction = (ws: string): void => feed({ t: 'action', ws });
/** An error row. Its own turn-end (same tick) says how the turn ended; with none (a start that failed) the row IS the end. */
const errorRows = new Set<string>();
export const noteErrorRow = (ws: string): void => {
  errorRows.add(ws);
  queueMicrotask(() => {
    if (errorRows.delete(ws)) feed({ t: 'turn-end', ws, result: 'error' });
  });
};
export const noteTurnEnd = (ws: string, result: 'ok' | 'error' | 'interrupted'): void => {
  errorRows.delete(ws);
  feed({ t: 'turn-end', ws, result });
};
export const noteLimitHit = (ws: string, account: string | null): void => feed({ t: 'limit', ws, account });

/** The periodic pass: windows that ran out, avis that were read. */
export function sweepMechanismWatches(): void {
  if (watches.size === 0) return;
  const now = clock();
  for (const w of watches) {
    if (!w.handle || w.decided) continue;
    let outcome: FiringOutcome | null = null;
    try {
      outcome = expire(w.state, now);
    } catch {
      /* an unreadable bus leaves it pending */
    }
    if (outcome) close(w, outcome);
  }
}
