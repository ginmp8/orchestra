// STAND-IN for #1075 (frozen interface v1) until its CONNECT — replaced by the upstream file. ONE host turn for an écoute's messages.

import { buildSlackEcoutePrompt, type SlackEcouteItem } from '../shared/slack-ecoute.ts';
import { listSlackEcoutes, recordSlackEcouteDelivered } from './slack-ecoute.ts';

export interface SlackEcouteTurnDeps {
  /** The Pause gate (`pauseRefusalById(id, 'auto')`). */
  paused: (workspaceId: string) => boolean;
  /** The Admission gate (`wakeHeldForMemory`): true = held. */
  held: (workspaceId: string) => Promise<boolean>;
  /** `sdkStartAndDeliver`: starts a Veille'd agent; true = the host accepted the turn. */
  start: (workspaceId: string, text: string) => Promise<boolean>;
}

let deps: SlackEcouteTurnDeps | null = null;
export function configureSlackEcouteTurn(d: SlackEcouteTurnDeps | null): void {
  deps = d;
}

export async function deliverSlackEcoute(ecouteId: string, messages: SlackEcouteItem[]): Promise<'delivered' | 'held' | 'failed'> {
  const ecoute = listSlackEcoutes().find((e) => e.id === ecouteId);
  if (!deps || !ecoute || !messages.length) return 'failed';
  if (deps.paused(ecoute.workspaceId) || (await deps.held(ecoute.workspaceId))) return 'held';
  if (!(await deps.start(ecoute.workspaceId, buildSlackEcoutePrompt(ecoute, messages)))) return 'failed';
  recordSlackEcouteDelivered(ecouteId, messages[messages.length - 1].ts);
  return 'delivered';
}
