// #1136 — the production wiring of the wait sources: live sessions, the parked record, the bus gates and the turn-error ladder.
import { sdkIsStopping, sdkOpenAsks } from './agent-sdk.ts';
import { parkedRequestIds } from './host-clients.ts';
import { askWaitId } from '../shared/human-waits-projection.ts';
import { readHumanGatesOrNull } from './human-gates.ts';
import { configureTurnErrorRetry } from './turn-error-retry.ts';
import { noteTurnStopped, startHumanWaitSources } from './human-wait-sources.ts';

export function startProductionHumanWaitSources(): void {
  configureTurnErrorRetry({ stopped: (wsId) => noteTurnStopped(wsId) });
  startHumanWaitSources({
    openAsks: sdkOpenAsks,
    stopping: sdkIsStopping,
    stillParked: ({ id, workspaceId }) => parkedRequestIds(workspaceId).some((requestId) => askWaitId({ workspaceId, requestId }) === id),
    openGates: () =>
      readHumanGatesOrNull()?.flatMap((g) =>
        g.askedByWorkspaceId ? [{ gateId: g.id, workspaceId: g.askedByWorkspaceId, question: g.question, openedAt: g.openedAt }] : [],
      ) ?? null,
  });
}
