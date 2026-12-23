// STAND-IN for #350 (interface v1: giveConge, the ONE path that gives a Congé). The loop's CONNECT replaces this file with #350's: take THEIRS.
import type { Conge } from '../shared/types.ts';

export type CongeResult = { ok: true; conge: Conge } | { ok: false; reason: string };

export async function giveConge(_workspaceId: string, _by: string): Promise<CongeResult> {
  return { ok: false, reason: 'the Congé (#350) is not in this build' };
}
