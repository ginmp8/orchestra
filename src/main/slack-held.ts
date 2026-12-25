// #1140 — what the bot holds between two messages, persisted (`$ORCHESTRA_HOME/slack/held.json`, 0600, atomic): the owner's messages
// waiting for a choice, and per workspace the wait thread he last answered in — where its next wait goes. Electron-free.
import fs from 'node:fs';
import path from 'node:path';
import type { SentWait } from '../shared/slack-held.ts';

export interface HeldMessage {
  /** The thread of the held message (`team:channel:ts`) — the choice is asked and answered there. */
  key: string;
  ts: string;
  text: string;
  /** A held channel mention: the direct-message thread of its named list — a choice written there counts too. */
  listKey?: string;
  /** What the message forwarded, if anything. */
  shared?: string;
  /** The waits as numbered when the question was posted. */
  options: SentWait[];
  at: number;
  /** Picked: kept as a tombstone, so a second choice neither delivers again nor starts anything. */
  done?: 'wait' | 'new';
}

interface HeldFile {
  version: 1;
  held: HeldMessage[];
  /** workspace id → the wait thread its next wait is posted in. */
  continued: Record<string, string>;
}

/** Newest kept (held and done together). */
export const HELD_MAX = 200;

let file: string | null = null;
let state: HeldFile | null = null;

export function configureSlackHeld(filePath: string | null): void {
  file = filePath;
  state = null;
}

function load(): HeldFile {
  if (state) return state;
  const empty: HeldFile = { version: 1, held: [], continued: {} };
  if (file) {
    try {
      const p = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<HeldFile>;
      if (Array.isArray(p.held)) empty.held = p.held.filter((h) => !!h && typeof h.key === 'string' && typeof h.ts === 'string' && typeof h.text === 'string' && Array.isArray(h.options));
      if (p.continued && typeof p.continued === 'object') {
        for (const [ws, key] of Object.entries(p.continued)) if (typeof key === 'string' && key) empty.continued[ws] = key;
      }
    } catch {
      /* missing or torn file ⇒ nothing held */
    }
  }
  state = empty;
  return empty;
}

function save(): void {
  if (!file || !state) return;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

export function heldMessage(key: string): HeldMessage | undefined {
  const h = load().held.find((x) => x.key === key || x.listKey === key);
  return h ? { ...h } : undefined;
}

/** Add or replace the record of `h.key`. */
export function setHeldMessage(h: HeldMessage): void {
  const s = load();
  s.held = [...s.held.filter((x) => x.key !== h.key), { ...h }].slice(-HELD_MAX);
  save();
}

/** « Nouvelle demande » created nothing: the message can be picked again. */
export function reopenHeldStart(key: string): void {
  const h = load().held.find((x) => x.key === key);
  if (h?.done !== 'new') return;
  delete h.done;
  save();
}

/** The owner answered in `key` (a wait thread of this workspace): its next wait goes there. */
export function noteWaitAnsweredInSlack(workspaceId: string, key: string): void {
  load().continued[workspaceId] = key;
  save();
}

/** A wait of this workspace was settled anywhere but in its Slack thread: the next one opens a new thread. */
export function noteWaitSettledElsewhere(workspaceId: string): void {
  const s = load();
  if (!(workspaceId in s.continued)) return;
  delete s.continued[workspaceId];
  save();
}

export function continuedWaitThread(workspaceId: string): string | undefined {
  return load().continued[workspaceId];
}
