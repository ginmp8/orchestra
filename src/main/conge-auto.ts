// #351 — the automatic Congé: one sweep gives, through #350's giveConge, the Congé a launcher forgot. Importable under node --test (store / clock / pause injected); wiring: conge-auto-host.ts.
import type { Workspace } from '../shared/types.ts';
import { congeRefusal } from '../shared/conge.ts';
import { autoCongeHold, congeAnswers, type CongeAutoFacts } from '../shared/conge-auto.ts';
import type { BusDb } from './bus.ts';
import { openGatesForRecipientAllRuns } from './bus.ts';
import { readReleasedDone } from './bus-liveness.ts';
import { readWaitingReaders } from './bus-wake.ts';

export interface CongeRosterDeps {
  workspaces(): readonly Workspace[];
  getWorkspace(id: string): Workspace | undefined;
  runIdOf(ws: Workspace): string;
}

export interface CongeAutoDeps extends CongeRosterDeps {
  now(): number;
  delayHours(): number;
  db(): BusDb | null;
  turnStartAt(ws: Workspace): number | null;
  paused(ws: Workspace): boolean;
  /** #612: a no-agent workspace's detached command is alive. */
  commandAlive(ws: Workspace): boolean;
  /** #350's `giveConge`. */
  giveConge(workspaceId: string, by: 'host'): Promise<{ ok: true } | { ok: false; reason: string }>;
  log(msg: string): void;
}

/** The roster's finished rule, and no `dispatch` from ANY run since: a grandparent's is filed in its own run, and here « finished » archives. */
function doneOf(d: CongeRosterDeps, db: BusDb, ws: Workspace): number | null {
  const done = readReleasedDone(db, { reader: ws.id, runId: d.runIdOf(ws) });
  if (!done) return null;
  return db.prepare("SELECT 1 FROM messages WHERE kind = 'dispatch' AND recipient = ? AND sequence > ? LIMIT 1").get(ws.id, done.sequence) ? null : done.at;
}

const activeTurn = (ws: Workspace): boolean => ws.status === 'running' || (ws.sdkPendingPrompts?.length ?? 0) > 0;

function waiting(d: CongeRosterDeps, db: BusDb, ws: Workspace): boolean {
  if (ws.status === 'waiting' || openGatesForRecipientAllRuns(db, ws.id).length > 0) return true;
  return readWaitingReaders(db, [{ reader: ws.id, runId: d.runIdOf(ws) }]).size > 0;
}

/** Every live workspace below `root`, through archived intermediates too (their children may still work). */
function descendants(d: CongeRosterDeps, root: Workspace): Workspace[] {
  const seen = new Set([root.id]);
  const out: Workspace[] = [root];
  for (let i = 0; i < out.length; i++) {
    for (const w of d.workspaces()) {
      if (w.parentId !== out[i].id || seen.has(w.id)) continue;
      seen.add(w.id);
      out.push(w);
    }
  }
  return out.slice(1).filter((w) => !w.archived);
}

function factsOf(d: CongeAutoDeps, db: BusDb, ws: Workspace): CongeAutoFacts {
  const unfinished = (c: Workspace): boolean =>
    activeTurn(c) || (c.noAgent ? d.commandAlive(c) : waiting(d, db, c) || doneOf(d, db, c) === null);
  return {
    refusal: congeRefusal(ws, d.getWorkspace),
    doneAt: doneOf(d, db, ws),
    lastTurnAt: d.turnStartAt(ws),
    active: activeTurn(ws),
    waiting: waiting(d, db, ws),
    unfinishedDescendant: descendants(d, ws).some(unfinished),
    paused: d.paused(ws),
    conge: ws.conge,
  };
}

/** One pass. Returns the ids given a Congé. Facts are read one worker at a time, right before its Congé. */
export async function sweepAutoConge(d: CongeAutoDeps): Promise<string[]> {
  const delay = d.delayHours();
  const db = d.db();
  if (delay <= 0 || !db) return [];
  const given: string[] = [];
  for (const { id } of [...d.workspaces()]) {
    try {
      const ws = d.getWorkspace(id); // re-read: an earlier Congé of this pass may have archived it
      if (!ws || ws.archived || congeRefusal(ws, d.getWorkspace) !== null) continue;
      if (autoCongeHold(factsOf(d, db, ws), delay, d.now()) !== null) continue;
      const r = await d.giveConge(id, 'host');
      if (r.ok) {
        given.push(id);
        d.log(`conge: the host released ${id} (finished for ${delay} h, no Congé from its launcher)`);
      } else d.log(`conge: the automatic Congé of ${id} was refused: ${r.reason}`);
    } catch (e) {
      d.log(`conge: the automatic Congé of ${id} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return given;
}

/** `bus status`: the finished, covered workers that hold no Congé yet — host-wide, and those of `runId`. */
export function finishedAwaitingConge(d: CongeRosterDeps, db: BusDb, runId: string): { total: number; inRun: number } {
  let total = 0;
  let inRun = 0;
  for (const ws of d.workspaces()) {
    if (ws.archived || congeRefusal(ws, d.getWorkspace) !== null) continue;
    const doneAt = doneOf(d, db, ws);
    if (doneAt === null || congeAnswers(ws.conge, doneAt)) continue;
    total++;
    if (ws.parentId === runId) inRun++; // its launcher's run — a sub-coordinator owns another
  }
  return { total, inRun };
}
