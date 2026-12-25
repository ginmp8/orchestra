// PLACEHOLDER of #1135's store (frozen interface v1), replaced by it at CONNECT: the signatures #1138 calls, in a file of its own.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { orchestraHome } from './platform';
import type { HumanWait, HumanWaitKind } from '../shared/human-waits.ts';

type How = 'answered' | 'dismissed' | 'archived' | 'deleted' | 'termine';
const listeners = new Set<() => void>();
const file = (): string => path.join(orchestraHome(), 'human-waits-placeholder.json');
const read = (): HumanWait[] => {
  try {
    return JSON.parse(fs.readFileSync(file(), 'utf8')) as HumanWait[];
  } catch {
    return [];
  }
};
const write = (all: HumanWait[]): void => {
  fs.writeFileSync(file(), JSON.stringify(all));
  for (const l of [...listeners]) l();
};

export function onHumanWaitsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function listHumanWaits(): HumanWait[] {
  return read().sort((a, b) => a.openedAt - b.openedAt);
}
export async function openHumanWait(input: { workspaceId: string; kind: HumanWaitKind; line: string; sure?: boolean }, now: number = Date.now()): Promise<HumanWait> {
  const all = read();
  const had = all.find((w) => w.workspaceId === input.workspaceId && w.kind === input.kind);
  const wait: HumanWait = had ? { ...had, line: input.line, sure: input.sure !== false } : { id: randomUUID(), workspaceId: input.workspaceId, kind: input.kind, line: input.line, sure: input.sure !== false, openedAt: now };
  write(had ? all.map((w) => (w.id === had.id ? wait : w)) : [...all, wait]);
  return wait;
}
export async function settleHumanWait(id: string, _how: How = 'dismissed'): Promise<{ ok: boolean }> {
  const all = read();
  if (!all.some((w) => w.id === id)) return { ok: false };
  write(all.filter((w) => w.id !== id));
  return { ok: true };
}
