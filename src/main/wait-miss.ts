// #1137 — « Il m'attendait »: the human says an agent was waiting and is not listed. Opens the wait through the one store (#1135), and counts ONE miss
// for a turn the judge read and called finished — never for a turn no model judged (off, excluded, live parent, stopped, failed call).
import { MISSED_WAIT_LINE, type MarkMissedWaitResult } from '../shared/wait-figures.ts';
import { recordWaitFigure } from './feature-store.ts';
import { listHumanWaits, openHumanWait } from './human-waits.ts';
import { orchestraHome } from './platform/index.ts';
import { store } from './store.ts';
import { judgedModelOf, missOpening } from './wait-figures.ts';
import { judgementOf } from './wait-judge-host.ts';

export async function markMissedWait(workspaceId: string): Promise<MarkMissedWaitResult> {
  // A verdict under way has missed nothing yet, and would close the wait this opens.
  await judgementOf(workspaceId);
  const ws = store.getWorkspace(workspaceId);
  if (!ws || ws.archived) return { ok: false, error: 'no such live workspace' };
  // A second click while the first is still opening it: the same turn, already counted.
  if (missOpening.has(workspaceId)) return { ok: true, counted: false };
  if (listHumanWaits().some((w) => w.workspaceId === workspaceId)) return { ok: false, error: `${ws.name} is already in « T'attend »` };
  const turn = ws.lastTurnEndAt;
  const counted = turn !== undefined && ws.missableTurn === turn && ws.missCountedTurn !== turn;
  // Claimed before the next await (the store mutates in memory at once): the same turn is never counted again.
  if (counted) void store.upsertWorkspace({ ...ws, missCountedTurn: turn });
  missOpening.add(workspaceId);
  try {
    const wait = await openHumanWait({ workspaceId, kind: 'words', line: MISSED_WAIT_LINE, sure: true });
    const after = store.getWorkspace(workspaceId);
    if (after) await store.upsertWorkspace({ ...after, missedWaitId: wait.id });
  } finally {
    missOpening.delete(workspaceId);
  }
  if (counted) recordWaitFigure(orchestraHome(), { figure: 'missed', model: judgedModelOf(workspaceId) });
  return { ok: true, counted };
}
