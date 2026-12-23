// #351 — production wiring of the automatic Congé (conge-auto.ts): store, bus, pause and turn clocks. Not importable under plain node --test (store / platform seam): conge-auto-wiring.test.ts pins it.
import { sweepAutoConge, finishedAwaitingConge, hostCongeLapsed, type CongeAutoDeps } from './conge-auto.ts';
import { giveConge, setHostCongeLapsed } from './conge.ts';
import { getBus } from './bus.ts';
import { log } from './logger.ts';
import { pauseRefusal } from './pause-gate';
import { store } from './store';
import { resolveWaveRunId } from './workspaces';
import { sdkTurnClock } from './agent-sdk';
import { noAgentRunner } from './noagent.ts';
import { mergedTurnStart } from '../shared/turn-clock.ts';
import { getCongeDelayHours } from './conge-delay-setting.ts';

const SWEEP_MS = 60_000;

/** Exported for the host testkit, which sweeps them on an injected clock. */
export const deps: CongeAutoDeps = {
  now: () => Date.now(),
  delayHours: () => getCongeDelayHours(),
  db: () => getBus(),
  workspaces: () => store.workspaces,
  getWorkspace: (id) => store.getWorkspace(id),
  runIdOf: (ws) => resolveWaveRunId(ws),
  turnStartAt: (ws) => mergedTurnStart(ws.lastTurnStartAt, sdkTurnClock(ws.id)),
  paused: (ws) => pauseRefusal(ws, 'auto') !== null,
  commandAlive: (ws) => noAgentRunner().running(ws.id),
  giveConge: (id, by) => giveConge(id, by),
  log: (m) => log.info(m),
};

let timer: NodeJS.Timeout | null = null;
let sweeping = false;

async function pass(): Promise<void> {
  // an absent / corrupt store.json falls back to EMPTY defaults: not the fleet (same gate as every destructive pass)
  if (sweeping || !store.loadedFromDisk) return;
  sweeping = true;
  try {
    await sweepAutoConge(deps);
  } catch (e) {
    log.warn('conge: the sweep failed', e);
  } finally {
    sweeping = false;
  }
}

export function startCongeAuto(): void {
  if (timer) return;
  // not at import: conge.ts sits in an import cycle and would reset it. Called before startCongeSweeper.
  setHostCongeLapsed((ws) => {
    const db = getBus();
    return !!db && hostCongeLapsed(deps, db, ws);
  });
  timer = setInterval(() => void pass(), SWEEP_MS);
  timer.unref?.();
}

export function stopCongeAuto(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

/** `bus status`: finished workers still waiting for a Congé; undefined with no bus (no line). */
export function congeAwaitingView(runId: string): { total: number; inRun: number } | undefined {
  const db = getBus();
  return db ? finishedAwaitingConge(deps, db, runId) : undefined;
}
