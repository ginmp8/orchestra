// #1047: acts made from the phone and Slack, counted at their entry (never in the shared handlers: the window and the CLI count their own).
// Each counts for the feature it uses AND for Accès mobile / Bot Slack, source human. `home` absent = nothing is counted.

import { FEATURE_CATALOGUE, partOf } from '../shared/feature-catalogue.ts';
import { outcomeOf } from '../shared/feature-outcome.ts';
import { recordAbandon, recordEmploi } from './feature-store.ts';

export type RemoteSurface = 'phone' | 'slack';
export type FeatureHome = (() => string) | undefined;

const UMBRELLA: Record<RemoteSurface, string> = { phone: 'Accès mobile', slack: 'Bot Slack' };
/** A preview nobody applied or cancelled (the page was killed) is an abandon after this long. */
export const PREVIEW_ABANDON_MS = 30 * 60_000;

export function recordRemoteEmploi(home: FeatureHome, surface: RemoteSurface, op: string, outcome: 'ok' | 'refused' | 'failed', durationMs?: number): void {
  if (!home) return;
  try {
    const part = partOf(surface, op);
    if (!part || part.kind !== 'act') return;
    const umbrella = FEATURE_CATALOGUE.find((f) => f.name === UMBRELLA[surface])?.id;
    for (const feature of new Set([part.feature, umbrella])) {
      if (feature) recordEmploi(home(), { feature, part: part.part, source: 'human', outcome, ...(durationMs === undefined ? {} : { durationMs }) });
    }
  } catch {
    /* counting never changes the act */
  }
}

/** A repeated request answered with the SAME object (the phone launch's request-id repeat) is one act. */
const counted = new WeakSet<object>();

export async function countRemote<T>(home: FeatureHome, surface: RemoteSurface, op: string, run: () => T | Promise<T>): Promise<T> {
  const started = Date.now();
  let result: T;
  try {
    result = await run();
  } catch (e) {
    recordRemoteEmploi(home, surface, op, 'failed', Date.now() - started);
    throw e;
  }
  if (result && typeof result === 'object') {
    if (counted.has(result)) return result;
    counted.add(result);
  }
  recordRemoteEmploi(home, surface, op, outcomeOf(result), Date.now() - started);
  return result;
}

/** The phone's previewed-but-not-applied Rewinds, one per workspace (the page shows one confirmation at a time). */
export function createRewindAbandons(home: FeatureHome, timeoutMs = PREVIEW_ABANDON_MS) {
  const pending = new Map<string, { rewindId: string; timer: NodeJS.Timeout }>();
  function take(wsId: string): string | undefined {
    const p = pending.get(wsId);
    if (!p) return undefined;
    clearTimeout(p.timer);
    pending.delete(wsId);
    return p.rewindId;
  }
  function abandon(wsId: string): void {
    if (take(wsId) === undefined || !home) return;
    try {
      const part = partOf('phone', '/mobile/rewind');
      if (part) recordAbandon(home(), { feature: part.feature, part: part.part, source: 'human' });
    } catch {
      /* counting never changes the act */
    }
  }
  return {
    previewed(wsId: string, rewindId: string): void {
      if (pending.get(wsId)?.rewindId === rewindId) return;
      abandon(wsId); // another message's confirmation replaced it
      const timer = setTimeout(() => abandon(wsId), timeoutMs);
      timer.unref?.();
      pending.set(wsId, { rewindId, timer });
    },
    /** The preview itself did not succeed: it is counted as such, and is no longer pending. */
    unpreviewed(wsId: string, rewindId: string): void {
      if (pending.get(wsId)?.rewindId === rewindId) take(wsId);
    },
    applied(wsId: string, rewindId: string): void {
      if (pending.get(wsId)?.rewindId === rewindId) take(wsId);
      else abandon(wsId);
    },
    cancelled(wsId: string, rewindId: string): void {
      if (pending.get(wsId)?.rewindId === rewindId) abandon(wsId);
    },
  };
}

/** Every `/mobile/*` call of the private channel goes through here; what counts is the catalogue's `act` parts. */
export function createPhoneCounter(home: FeatureHome, abandonAfterMs?: number) {
  const rewinds = createRewindAbandons(home, abandonAfterMs);
  return async function <T>(route: string, msg: Record<string, unknown>, run: () => T | Promise<T>): Promise<T> {
    const id = typeof msg.id === 'string' ? msg.id : '';
    const rewindId = typeof msg.rewindId === 'string' ? msg.rewindId : '';
    if (route === '/mobile/rewind-preview') {
      // A preview is no emploi; one that is refused or breaks is a refused / failed Rewind.
      rewinds.previewed(id, rewindId);
      try {
        const result = await run();
        const outcome = outcomeOf(result);
        if (outcome !== 'ok') {
          rewinds.unpreviewed(id, rewindId);
          recordRemoteEmploi(home, 'phone', '/mobile/rewind', outcome);
        }
        return result;
      } catch (e) {
        rewinds.unpreviewed(id, rewindId);
        recordRemoteEmploi(home, 'phone', '/mobile/rewind', 'failed');
        throw e;
      }
    }
    if (route === '/mobile/rewind-cancel') {
      rewinds.cancelled(id, rewindId);
      return run();
    }
    if (route === '/mobile/rewind') rewinds.applied(id, rewindId);
    return countRemote(home, 'phone', route, run);
  };
}
