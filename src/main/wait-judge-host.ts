// « T'attend » (#1135) — the daemon's wiring of the waits in words: the human writing ends one, a turn end is judged and opens / updates / closes it.

import { log } from './logger';
import { platform } from './platform';
import { store } from './store';
import { setTurnWatcher } from './agent-sdk';
import { judgeTurnEnd, judgeable, supersedeJudgements } from './wait-judge';
import { onHumanWaitsChange, openHumanWait, reconcileHumanWaits, settleWorkspaceWaits, wordsWaitOf } from './human-waits';
import { HUMAN_TAIL } from '../shared/wait-judge.ts';

/** The human's last message per workspace — memory only; after a restart a turn is judged without it. */
const lastHuman = new Map<string, string>();

function failed(what: string): (e: unknown) => void {
  return (e) => log.warn(`wait-judge: ${what} failed`, e);
}

/** A successful turn end: ask the judge, then open, keep or close the wait in words. Never awaited by the session. */
export async function onTurnEnded(workspaceId: string, turn: { agentMessage: string; superseded: boolean }): Promise<void> {
  if (turn.superseded || !judgeable(workspaceId)) return;
  const verdict = await judgeTurnEnd({
    workspaceId,
    humanMessage: lastHuman.get(workspaceId) ?? '',
    agentMessage: turn.agentMessage,
    openLine: wordsWaitOf(workspaceId)?.line,
  });
  if (!verdict || 'failure' in verdict) return;
  if (verdict.verdict === 'attend') await openHumanWait({ workspaceId, kind: 'words', line: verdict.line, sure: verdict.sure });
  else await settleWorkspaceWaits(workspaceId, 'termine', 'words');
}

let unsubscribe: (() => void) | null = null;

/** The judgement under way per workspace, its wait applied: « il m'attendait » answers after it. */
const judging = new Map<string, Promise<void>>();
export const judgementOf = (workspaceId: string): Promise<void> | undefined => judging.get(workspaceId);

export function startWaitJudgeHost(): void {
  // « rien à faire » also drops a verdict still being computed: it must not reopen the row.
  unsubscribe = onHumanWaitsChange((c) => {
    if (c.type === 'settled' && c.how === 'dismissed') supersedeJudgements(c.wait.workspaceId);
  });
  setTurnWatcher({
    humanWrote(workspaceId, text) {
      supersedeJudgements(workspaceId);
      if (!store.getWorkspace(workspaceId)?.judgingExcluded) lastHuman.set(workspaceId, text.slice(-HUMAN_TAIL));
      void settleWorkspaceWaits(workspaceId, 'answered', 'words').catch(failed('settling an answered wait'));
    },
    turnStarted: supersedeJudgements,
    turnEnded(workspaceId, turn) {
      const run: Promise<void> = onTurnEnded(workspaceId, turn)
        .catch(failed('judging a turn end'))
        .finally(() => {
          if (judging.get(workspaceId) === run) judging.delete(workspaceId);
        });
      judging.set(workspaceId, run);
    },
  });
  void reconcileHumanWaits().catch(failed('reconciling the waits'));
}

export function stopWaitJudgeHost(): void {
  unsubscribe?.();
  unsubscribe = null;
  setTurnWatcher(null);
}

/** Keep a workspace's messages from the judge (or let them through again). */
export async function setJudgingExcluded(workspaceId: string, excluded: boolean): Promise<void> {
  const ws = store.getWorkspace(workspaceId);
  if (!ws) throw new Error(`unknown workspace ${workspaceId}`);
  const next = { ...ws, judgingExcluded: excluded === true }; // stored false, not absent: the renderer MERGES updates
  await store.upsertWorkspace(next);
  if (next.judgingExcluded) {
    supersedeJudgements(workspaceId);
    lastHuman.delete(workspaceId);
  }
  platform.broadcast('workspace:update', next);
}
