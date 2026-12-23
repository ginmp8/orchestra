// PROVISIONAL (#352): ticket #350 OWNS this file — at its CONNECT take 350's version whole.
import { spawnedByAgent } from './naming-policy.ts';
import type { Workspace } from './types.ts';

/** True when an agent spawned `ws`. Unknown = false. */
export function isAgentSpawned(ws: Workspace): boolean {
  return spawnedByAgent(ws);
}
