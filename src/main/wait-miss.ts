// #1137 — « Il m'attendait »: the human says the judge missed a wait. Opens it through the one store (#1135) and counts ONE miss per turn.
import { MISSED_WAIT_LINE, type MarkMissedWaitResult } from '../shared/wait-figures.ts';
import { recordWaitFigure } from './feature-store.ts';
import { listHumanWaits, openHumanWait } from './human-waits.ts';
import { orchestraHome } from './platform/index.ts';
import { store } from './store.ts';
import { getWaitJudgeModel } from './wait-judge-model-setting.ts';

/** Workspaces whose wait is being opened by a miss: the judge did not open it. */
const opening = new Set<string>();
export const isMissOpening = (workspaceId: string): boolean => opening.has(workspaceId);

export async function markMissedWait(workspaceId: string): Promise<MarkMissedWaitResult> {
  const ws = store.getWorkspace(workspaceId);
  if (!ws || ws.archived) return { ok: false, error: 'no such live workspace' };
  // A second click while the first is still opening it: the same turn, already counted.
  if (opening.has(workspaceId)) return { ok: true, counted: false };
  const open = listHumanWaits();
  if (open.some((w) => w.workspaceId === workspaceId)) return { ok: false, error: `${ws.name} is already in « T'attend »` };
  const before = store.getWorkspace(workspaceId) ?? ws;
  const turn = before.lastTurnEndAt ?? 0;
  const counted = before.missCountedTurn !== turn;
  // Claimed before the next await (the store mutates in memory at once): a second click on the same turn counts nothing.
  if (counted) void store.upsertWorkspace({ ...before, missCountedTurn: turn });
  opening.add(workspaceId);
  try {
    const wait = await openHumanWait({ workspaceId, kind: 'words', line: MISSED_WAIT_LINE, sure: true });
    const after = store.getWorkspace(workspaceId);
    if (after && wait) await store.upsertWorkspace({ ...after, missedWaitId: wait.id });
  } finally {
    opening.delete(workspaceId);
  }
  if (counted) recordWaitFigure(orchestraHome(), { figure: 'missed', model: getWaitJudgeModel() });
  return { ok: true, counted };
}
