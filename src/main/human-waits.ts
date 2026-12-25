// STUB until CONNECT 1135: the frozen names over an in-memory set — 1135's persisted store replaces this file.

import { platform } from './platform';
import type { HumanWait } from '../shared/human-waits';

const open = new Map<string, HumanWait>();
const listeners = new Set<() => void>();

export function listHumanWaits(): HumanWait[] {
  return [...open.values()].sort((a, b) => a.openedAt - b.openedAt);
}

function changed(): void {
  platform.broadcast('human-waits:update', listHumanWaits());
  for (const l of listeners) l();
}

export function onHumanWaitsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function openHumanWait(wait: HumanWait): void {
  open.set(wait.id, wait);
  changed();
}

export function settleHumanWait(id: string, _how: 'nothing-to-do' | 'answered'): boolean {
  if (!open.delete(id)) return false;
  changed();
  return true;
}
