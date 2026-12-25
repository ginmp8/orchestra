// « T'attend » (#1135) — the ONE store of the waits (in store.json, apart from the workspace status). Every opening, update and settling goes through here:
// it persists, tells the in-daemon subscribers and pushes the whole open set to the clients.

import { randomBytes } from 'node:crypto';
import { log } from './logger';
import { platform } from './platform';
import { store } from './store';
import {
  HUMAN_WAIT_ENDS,
  byWaitAge,
  cleanWaitLine,
  type HumanWait,
  type HumanWaitChange,
  type HumanWaitEnd,
  type HumanWaitKind,
  type OpenHumanWait,
} from '../shared/human-waits.ts';

type Listener = (change: HumanWaitChange) => void;
const listeners = new Set<Listener>();

export function onHumanWaitsChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The open waits, oldest first. */
export function listHumanWaits(): HumanWait[] {
  return [...store.getHumanWaits()].sort(byWaitAge);
}

/** The open wait in words of a workspace (at most one). */
export function wordsWaitOf(workspaceId: string): HumanWait | undefined {
  return store.getHumanWaits().find((w) => w.workspaceId === workspaceId && w.kind === 'words');
}

export function broadcastHumanWaits(): void {
  platform.broadcast('human-waits:update', { waits: listHumanWaits() });
}

function publish(change: HumanWaitChange): void {
  for (const listener of [...listeners]) {
    try {
      listener(change);
    } catch (e) {
      log.warn('human-waits: a subscriber failed', e);
    }
  }
  broadcastHumanWaits();
}

/** Open a workspace's wait, or update the one already open (which keeps its age). */
export async function openHumanWait(input: OpenHumanWait, now: number = Date.now()): Promise<HumanWait> {
  const all = store.getHumanWaits();
  const line = cleanWaitLine(input.line);
  const sure = input.sure !== false;
  const existing = all.find((w) =>
    input.id !== undefined ? w.id === input.id : w.workspaceId === input.workspaceId && w.kind === input.kind,
  );
  if (existing) {
    if (existing.line === line && existing.sure === sure) return existing;
    const updated: HumanWait = { ...existing, line, sure };
    const saved = store.setHumanWaits(all.map((w) => (w.id === existing.id ? updated : w)));
    publish({ type: 'updated', wait: updated }); // before the disk write: a settle arriving meanwhile must be told AFTER
    await saved;
    return updated;
  }
  // 8 hex: `orchestra wait list` prints an id's first 8 characters, and `wait settle` takes it back.
  const wait: HumanWait = { id: input.id ?? randomBytes(4).toString('hex'), workspaceId: input.workspaceId, kind: input.kind, line, sure, openedAt: now };
  const saved = store.setHumanWaits([...all, wait]);
  publish({ type: 'opened', wait });
  await saved;
  return wait;
}

/** End one wait. `{ ok: false }` when it is not open (already settled by another surface). */
export async function settleHumanWait(id: string, how: HumanWaitEnd = 'dismissed'): Promise<{ ok: boolean }> {
  if (!HUMAN_WAIT_ENDS.includes(how)) throw new Error(`unknown end of wait: ${String(how)} (${HUMAN_WAIT_ENDS.join(', ')})`);
  const all = store.getHumanWaits();
  const wait = all.find((w) => w.id === id);
  if (!wait) return { ok: false };
  const saved = store.setHumanWaits(all.filter((w) => w.id !== id));
  publish({ type: 'settled', wait, how });
  await saved;
  return { ok: true };
}

/** End the waits of a workspace (of one `kind` when given): its human wrote, or it is archived / deleted. */
export async function settleWorkspaceWaits(workspaceId: string, how: HumanWaitEnd, kind?: HumanWaitKind): Promise<void> {
  for (const w of store.getHumanWaits().filter((x) => x.workspaceId === workspaceId && (!kind || x.kind === kind))) {
    await settleHumanWait(w.id, how);
  }
}

/** At host start: end the waits of workspaces that are gone, then push the set to whoever is already attached. */
export async function reconcileHumanWaits(): Promise<void> {
  for (const w of store.getHumanWaits()) {
    const ws = store.getWorkspace(w.workspaceId);
    if (!ws) await settleHumanWait(w.id, 'deleted');
    else if (ws.archived) await settleHumanWait(w.id, 'archived');
  }
  broadcastHumanWaits();
}
