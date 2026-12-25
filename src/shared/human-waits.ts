// « T'attend » (#1135, spec #1134) — the wait record and its pure rules. A wait is its OWN record, never the workspace's `waiting` status (reset at boot,
// cleared by reading, acted on by the Veille / Congé / liveness). Electron-free.

export type HumanWaitKind = 'words' | 'formal-question' | 'permission' | 'gate' | 'stopped';

export interface HumanWaitSlackThread {
  channel: string;
  ts: string;
}

export interface HumanWait {
  id: string;
  workspaceId: string;
  kind: HumanWaitKind;
  /** What the human must do. */
  line: string;
  /** False: the judge could have decided either way (shown « pas sûr »). */
  sure: boolean;
  /** Epoch ms. A re-judged wait that stays open keeps it. */
  openedAt: number;
  slackThread?: HumanWaitSlackThread;
}

/** What ended a wait: `answered` = the human wrote to the agent, `dismissed` = « rien à faire », `termine` = a later turn showed it no longer waits. */
export type HumanWaitEnd = 'answered' | 'dismissed' | 'archived' | 'deleted' | 'termine';
export const HUMAN_WAIT_ENDS: readonly HumanWaitEnd[] = ['answered', 'dismissed', 'archived', 'deleted', 'termine'];

/** A change of the open set, told to the in-daemon subscribers. */
export type HumanWaitChange =
  | { type: 'opened'; wait: HumanWait }
  | { type: 'updated'; wait: HumanWait }
  | { type: 'settled'; wait: HumanWait; how: HumanWaitEnd };

export interface OpenHumanWait {
  workspaceId: string;
  kind: HumanWaitKind;
  line: string;
  sure?: boolean;
  /** For the kinds that can hold several waits per workspace; absent ⇒ one per (workspace, kind). */
  id?: string;
}

/** The longest line kept (the judge is asked for 12 words; a formal question's own text is longer). */
export const WAIT_LINE_MAX = 200;

export function cleanWaitLine(line: string): string {
  const one = line.replace(/\s+/g, ' ').trim();
  return one.length <= WAIT_LINE_MAX ? one : `${one.slice(0, WAIT_LINE_MAX - 1)}…`;
}

export function byWaitAge(a: HumanWait, b: HumanWait): number {
  return a.openedAt - b.openedAt || a.id.localeCompare(b.id);
}

/** A stored record that reads back; a torn or foreign one is dropped. */
export function isHumanWait(x: unknown): x is HumanWait {
  const w = x as Partial<HumanWait> | null;
  return !!w && typeof w.id === 'string' && typeof w.workspaceId === 'string' && typeof w.kind === 'string' && typeof w.line === 'string' && typeof w.sure === 'boolean' && typeof w.openedAt === 'number';
}

/** « 3 min », « 2 h », « 4 j ». */
export function formatWaitAge(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} j`;
}

/** Rows shown before « Voir les N autres ». */
export const WAITING_SHOWN = 5;
