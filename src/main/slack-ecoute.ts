// Écoute Slack (#1072): the host's store of open écoutes, `$ORCHESTRA_HOME/slack/ecoutes.json`. Interface of #1075 (v1) — its CONNECT replaces this file.

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { SlackEcoute } from '../shared/slack-ecoute.ts';

let file: string | null = null;
let list: SlackEcoute[] | null = null;
const listeners = new Set<() => void>();

export function configureSlackEcoutes(filePath: string | null): void {
  file = filePath;
  list = null;
}

function load(): SlackEcoute[] {
  if (list) return list;
  list = [];
  if (file) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { ecoutes?: SlackEcoute[] };
      if (Array.isArray(parsed.ecoutes)) list = parsed.ecoutes;
    } catch {
      /* missing or torn file ⇒ no écoute: nothing may be posted */
    }
  }
  return list;
}

function save(): void {
  if (file) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ ecoutes: list }), { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
  }
  for (const l of listeners) l();
}

export function openSlackEcoute(input: Pick<SlackEcoute, 'workspaceId' | 'team' | 'channel' | 'threadTs' | 'awaited' | 'link'>): SlackEcoute {
  const e: SlackEcoute = { ...input, id: randomUUID().slice(0, 8), openedAt: Date.now() };
  list = [...load(), e];
  save();
  return e;
}

export function listSlackEcoutes(workspaceId?: string): SlackEcoute[] {
  return load().filter((e) => !workspaceId || e.workspaceId === workspaceId);
}

export function closeSlackEcoute(id: string): boolean {
  const next = load().filter((e) => e.id !== id);
  if (next.length === load().length) return false;
  list = next;
  save();
  return true;
}

export function onSlackEcoutesChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
