// STAND-IN for #350 (interface v1: isAgentSpawned, congeRefusal). The loop's CONNECT replaces this file with #350's: take THEIRS.
import type { Workspace } from './types.ts';
import { coordinatorOf } from './run-position.ts';

export function isAgentSpawned(ws: Workspace): boolean {
  return !!(ws.namedByParent || ws.spawnRole);
}

/** null = `ws` may receive a Congé. */
export function congeRefusal(ws: Workspace | undefined, lookup: (id: string) => Workspace | undefined): string | null {
  if (!ws) return 'unknown workspace';
  if (!isAgentSpawned(ws)) return 'not spawned by an agent';
  if (ws.host?.kind === 'sandbox') return 'a sandbox agent';
  const launcher = coordinatorOf(ws, lookup);
  if (launcher?.noAgent) return 'a member of a Boucle';
  if (!launcher || launcher.archived) return 'no live launcher';
  return null;
}
