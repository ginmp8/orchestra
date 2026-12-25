// #1136 — the production wiring of the wait sources: live sessions, the parked record, the bus gates and the turn-error ladder.
import { sdkIsStopping, sdkOpenAsks } from './agent-sdk.ts';
import { isParked } from './host-clients.ts';
import { readHumanGatesOrNull } from './human-gates.ts';
import { configureTurnErrorRetry } from './turn-error-retry.ts';
import { noteTurnStopped, startHumanWaitSources } from './human-wait-sources.ts';

export function startProductionHumanWaitSources(): void {
  configureTurnErrorRetry({ stopped: (wsId) => noteTurnStopped(wsId) });
  startHumanWaitSources({
    openAsks: sdkOpenAsks,
    stopping: sdkIsStopping,
    stillParked: (waitId) => {
      const [, wsId, ...rest] = waitId.split(':');
      return isParked(wsId, rest.join(':'));
    },
    openGates: () =>
      readHumanGatesOrNull()?.flatMap((g) =>
        g.askedByWorkspaceId ? [{ gateId: g.id, workspaceId: g.askedByWorkspaceId, question: g.question, openedAt: g.openedAt }] : [],
      ) ?? null,
  });
}
