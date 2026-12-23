// PLACEHOLDER of #1075's store (interface v1), written by #1079 so the views run before the CONNECT: the CONNECT merge takes #1075's file.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import type { SlackEcoute } from '../shared/slack-ecoute.ts';

const file = (): string => path.join(process.env.ORCHESTRA_HOME || path.join(os.homedir(), '.orchestra'), 'slack', 'ecoutes.json');
const listeners = new Set<() => void>();

function read(): SlackEcoute[] {
  try {
    return JSON.parse(fs.readFileSync(file(), 'utf8')) as SlackEcoute[];
  } catch {
    return [];
  }
}
function write(all: SlackEcoute[]): void {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(`${file()}.tmp`, JSON.stringify(all), { mode: 0o600 });
  fs.renameSync(`${file()}.tmp`, file());
  for (const l of listeners) l();
}

export function openSlackEcoute(input: Omit<SlackEcoute, 'id' | 'openedAt' | 'lastDeliveredTs'>): SlackEcoute {
  const ecoute: SlackEcoute = { ...input, id: randomUUID(), openedAt: Date.now() };
  write([...read(), ecoute]);
  return ecoute;
}
export function listSlackEcoutes(workspaceId?: string): SlackEcoute[] {
  return read().filter((e) => workspaceId === undefined || e.workspaceId === workspaceId);
}
export function closeSlackEcoute(id: string): boolean {
  const all = read();
  const rest = all.filter((e) => e.id !== id);
  if (rest.length === all.length) return false;
  write(rest);
  return true;
}
export function onSlackEcoutesChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
