// STAND-IN for #1075 (frozen interface v1) until its CONNECT — replaced by the upstream file. The persisted open écoutes.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { SlackEcoute } from '../shared/slack-ecoute.ts';
import { compareSlackTs } from '../shared/slack-ecoute-catchup.ts';

let file: string | null = null;
const listeners = new Set<() => void>();

export function configureSlackEcoutes(to: string | null): void {
  file = to;
}

function read(): SlackEcoute[] {
  if (!file) return [];
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as SlackEcoute[];
  } catch {
    return [];
  }
}

function write(list: SlackEcoute[]): void {
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(list), { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
  for (const l of listeners) l();
}

export function openSlackEcoute(input: Omit<SlackEcoute, 'id' | 'openedAt' | 'lastDeliveredTs'>): SlackEcoute {
  const e: SlackEcoute = { ...input, id: randomUUID(), openedAt: Date.now() };
  write([...read(), e]);
  return e;
}

export function listSlackEcoutes(workspaceId?: string): SlackEcoute[] {
  return read().filter((e) => !workspaceId || e.workspaceId === workspaceId);
}

export function closeSlackEcoute(id: string): boolean {
  const list = read();
  const rest = list.filter((e) => e.id !== id);
  if (rest.length === list.length) return false;
  write(rest);
  return true;
}

export function recordSlackEcouteDelivered(id: string, ts: string): void {
  write(read().map((e) => (e.id === id && (!e.lastDeliveredTs || compareSlackTs(ts, e.lastDeliveredTs) > 0) ? { ...e, lastDeliveredTs: ts } : e)));
}

export function onSlackEcoutesChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
