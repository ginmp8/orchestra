// #1136 — opens and settles, in the one wait store, the waits of the kinds that have their own lifecycle: formal questions, permission
// requests, gates to the human (level-triggered: what is open now vs what is recorded) and turns stopped on an error or the turn limit.
// Also mirrors the open-wait count onto each workspace (the row's « En attente » glyph).
import { log } from './logger.ts';
import { platform } from './platform/index.ts';
import { store } from './store.ts';
import { listHumanWaits, onHumanWaitsChange, openHumanWait, settleHumanWait } from './human-waits.ts';
import { hasLiveParent } from '../shared/notify-scope.ts';
import {
  projectHumanWaits, stopLine, stopWaitId,
  type OpenAsk, type OpenGate, type TurnStop,
} from '../shared/human-waits-projection.ts';
import type { HumanWait, HumanWaitEnd } from '../shared/human-waits.ts';

export interface HumanWaitPorts {
  /** Formal questions and permissions parked in the live sessions. */
  openAsks(): OpenAsk[];
  /** A request parked before a restart, not re-raised yet: its CLI still waits. */
  stillParked(waitId: string): boolean;
  /** The app is stopping this workspace's session (restart, account move, hibernation). */
  stopping(wsId: string): boolean;
  /** Open gates to the human; null = the bus cannot be read (nothing is settled on that). */
  openGates(): OpenGate[] | null;
}

let ports: HumanWaitPorts | null = null;
/** Turns that asked a formal question: their words open no second row. */
const formalTurns = new Map<string, number>();
const turnStarts = new Map<string, number>();
/** Rows the human cleared with « rien à faire » while their source is still open: not reopened. */
const dismissed = new Set<string>();
let unsubscribe: (() => void) | null = null;

const DERIVED: ReadonlySet<HumanWait['kind']> = new Set(['formal-question', 'permission', 'gate']);
const listed = (wsId: string): boolean => {
  const ws = store.getWorkspace(wsId);
  return !!ws && !ws.archived;
};

export function startHumanWaitSources(p: HumanWaitPorts): void {
  stopHumanWaitSources();
  ports = p;
  unsubscribe = onHumanWaitsChange((change) => {
    if (change.type === 'settled' && change.how === 'dismissed') dismissed.add(change.wait.id);
    const { wait } = change;
    // Words opened for a turn that asked a formal question do not stay. Deferred: every listener sees the open before the settle.
    if (change.type !== 'settled' && wait.kind === 'words' && formalTurns.has(wait.workspaceId)) queueMicrotask(() => settleHumanWait(wait.id, 'closed'));
    void syncWorkspaceWaitCounts();
  });
  syncHumanWaits();
  void syncWorkspaceWaitCounts();
}

export function stopHumanWaitSources(): void {
  unsubscribe?.();
  unsubscribe = null;
  ports = null;
  formalTurns.clear();
  turnStarts.clear();
  dismissed.clear();
}

/** Bring the recorded waits in line with what is open now. Called on every park, answer, gate change and workspace removal. */
export function syncHumanWaits(): void {
  if (!ports) return;
  try {
    const recorded = listHumanWaits();
    const gates = ports.openGates();
    const asks = ports.openAsks();
    for (const a of asks) if (a.kind === 'formal-question') formalTurns.set(a.workspaceId, turnStarts.get(a.workspaceId) ?? a.openedAt);
    const wanted = projectHumanWaits({ recorded: [], asks, gates: gates ?? [], formalTurns }).filter((w) => listed(w.workspaceId));
    const wantedIds = new Set(wanted.map((w) => w.id));
    const known = new Set(recorded.map((w) => w.id));
    for (const w of recorded) {
      if (!listed(w.workspaceId)) settleHumanWait(w.id, 'closed');
      else if (DERIVED.has(w.kind) && !wantedIds.has(w.id) && !(w.kind === 'gate' ? gates === null : ports.stillParked(w.id))) settleHumanWait(w.id, 'answered');
    }
    for (const id of dismissed) if (!wantedIds.has(id) && !(gates === null && id.startsWith('gate:'))) dismissed.delete(id);
    for (const w of wanted) if (!known.has(w.id) && !dismissed.has(w.id)) openHumanWait(w);
  } catch (e) {
    log.warn('human-waits: sync failed', e);
  }
}

/** A turn was handed to the agent: it is not stopped any more, and it has asked nothing yet. */
export function noteTurnStarted(wsId: string): void {
  turnStarts.set(wsId, Date.now());
  formalTurns.delete(wsId);
  noteTurnResumed(wsId);
}

/** The agent went on (a turn ended cleanly, or the conversation was cleared): the stop is over. */
export function noteTurnResumed(wsId: string): void {
  if (ports) settleHumanWait(stopWaitId(wsId), 'closed');
}

/** True when this turn asked a formal question: its final words are not judged into a second row. */
export function askedFormalQuestionThisTurn(wsId: string): boolean {
  return formalTurns.has(wsId);
}

/** A turn stopped on an error nobody retries, or on its turn limit. No model call. A usage limit resumes by itself: no wait. */
export function noteTurnStopped(wsId: string, stop: TurnStop = 'error'): void {
  if (!ports || ports.stopping(wsId)) return;
  const ws = store.getWorkspace(wsId);
  if (!ws || ws.archived || ws.lastStopReason === 'usage_limit') return;
  if (hasLiveParent(ws, (id) => store.getWorkspace(id))) return; // its parent handles the rest
  const why: TurnStop = ws.lastStopReason === 'max_turns' ? 'max_turns' : stop;
  openHumanWait({ id: stopWaitId(wsId), workspaceId: wsId, kind: 'stopped', line: stopLine(why), sure: true });
}

/** Keeps `Workspace.openHumanWaitCount` equal to the open set (absent, never 0): the row's « En attente » glyph. */
export async function syncWorkspaceWaitCounts(): Promise<void> {
  for (const { id } of [...store.workspaces]) {
    // Read per step: the loop yields on each write, and a workspace can move or be deleted meanwhile.
    const ws = store.getWorkspace(id);
    if (!ws) continue;
    const next = listHumanWaits().filter((w) => w.workspaceId === id).length || undefined;
    if (ws.openHumanWaitCount === next) continue;
    // Explicit `undefined`: the renderer MERGES workspace:update.
    const updated = { ...ws, openHumanWaitCount: next };
    try {
      await store.upsertWorkspace(updated);
    } catch (e) {
      log.warn(`human-waits: count not persisted for ${id}`, e);
      continue;
    }
    platform.broadcast('workspace:update', updated);
  }
}
