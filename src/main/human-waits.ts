// PLACEHOLDER (ticket #1136): #1135 owns the wait store — take ITS file at the CONNECT merge and point human-wait-sources.ts at it.
// Only the four frozen names #1136 calls: openHumanWait, settleHumanWait, listHumanWaits, onHumanWaitsChange.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { orchestraHome } from './platform/index.ts';
import type { HumanWait, HumanWaitEnd } from '../shared/human-waits.ts';

export type HumanWaitChange = { type: 'opened' | 'updated'; wait: HumanWait } | { type: 'settled'; wait: HumanWait; how: HumanWaitEnd };

const file = (): string => path.join(orchestraHome(), 'human-waits.json');
let cache: { home: string; waits: HumanWait[] } | null = null;
const listeners = new Set<(change: HumanWaitChange) => void>();

function load(): HumanWait[] {
  if (cache?.home === orchestraHome()) return cache.waits;
  let waits: HumanWait[] = [];
  try {
    waits = JSON.parse(fs.readFileSync(file(), 'utf8')) as HumanWait[];
  } catch {
    /* none yet */
  }
  cache = { home: orchestraHome(), waits };
  return waits;
}

function save(change: HumanWaitChange): void {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(`${file()}.tmp`, JSON.stringify(load()));
  fs.renameSync(`${file()}.tmp`, file());
  for (const listener of listeners) listener(change);
}

/** Opens a wait; `id` of an open one updates its line and keeps its age. */
export function openHumanWait(input: Omit<HumanWait, 'id' | 'openedAt'> & { id?: string; openedAt?: number }): HumanWait {
  const waits = load();
  const known = waits.find((w) => w.id === input.id);
  if (known) {
    Object.assign(known, { line: input.line, sure: input.sure });
    save({ type: 'updated', wait: known });
    return known;
  }
  const wait: HumanWait = { ...input, id: input.id ?? randomUUID(), openedAt: input.openedAt ?? Date.now() };
  waits.push(wait);
  save({ type: 'opened', wait });
  return wait;
}

export function settleHumanWait(id: string, how: HumanWaitEnd): boolean {
  const waits = load();
  const i = waits.findIndex((w) => w.id === id);
  if (i < 0) return false;
  const [wait] = waits.splice(i, 1);
  save({ type: 'settled', wait, how });
  return true;
}

export function listHumanWaits(): HumanWait[] {
  return [...load()].sort((a, b) => a.openedAt - b.openedAt);
}

export function onHumanWaitsChange(listener: (change: HumanWaitChange) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
