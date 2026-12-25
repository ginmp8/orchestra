// #1137 — counts what the judge did: its calls, the waits it opened, the ones the human dismissed. Figures only, never a line or a message.
import type { HumanWaitChange } from '../shared/human-waits.ts';
import { recordWaitFigure } from './feature-store.ts';
import { onHumanWaitsChange } from './human-waits.ts';
import { orchestraHome } from './platform/index.ts';
import { store } from './store.ts';
import { getWaitJudgeModel } from './wait-judge-model-setting.ts';
import { isMissOpening } from './wait-miss.ts';

/** One judging call with `model`: a verdict (`sure`), or no verdict at all (`null`). */
export function recordJudgeCall(model: string, verdict: { sure: boolean } | null): void {
  const home = orchestraHome();
  if (!verdict) return recordWaitFigure(home, { figure: 'failed', model });
  recordWaitFigure(home, { figure: 'judged', model });
  if (!verdict.sure) recordWaitFigure(home, { figure: 'unsure', model });
}

function count(change: HumanWaitChange): void {
  const { wait } = change;
  if (wait.kind !== 'words') return;
  if (change.type === 'opened' && !isMissOpening(wait.workspaceId)) {
    recordWaitFigure(orchestraHome(), { figure: 'opened', model: getWaitJudgeModel() });
  }
  // « Rien à faire » on a wait the judge opened: a possible wrong alert. A wait the human opened himself is not one.
  if (change.type === 'settled' && change.how === 'dismissed' && store.getWorkspace(wait.workspaceId)?.missedWaitId !== wait.id) {
    recordWaitFigure(orchestraHome(), { figure: 'nothing-to-do', model: getWaitJudgeModel() });
  }
}

let unsubscribe: (() => void) | null = null;

export function startWaitFigures(): void {
  unsubscribe ??= onHumanWaitsChange(count);
}

export function stopWaitFigures(): void {
  unsubscribe?.();
  unsubscribe = null;
}
