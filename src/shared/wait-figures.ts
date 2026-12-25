// #1137 — the judge's error count in the feature report: day × figure × model. A row holds no message, no line, no workspace.

export const WAIT_FIGURE_FEATURE = 'waiting-list';

export const WAIT_FIGURES = ['judged', 'opened', 'unsure', 'missed', 'nothing-to-do', 'failed'] as const;
export type WaitFigure = (typeof WAIT_FIGURES)[number];

export interface WaitFigureRow {
  day: string;
  figure: WaitFigure;
  model: string;
  n: number;
}

export interface WaitFigures {
  /** Turns that got a verdict. */
  judged: number;
  /** Waits in words the judge opened. */
  opened: number;
  unsure: number;
  /** « Il m'attendait »: a wait the judge did not open. */
  missed: number;
  /** « Rien à faire » on a wait in words the judge opened: a possible wrong alert. */
  nothingToDo: number;
  /** Calls that gave no verdict. */
  failed: number;
  /** model → calls made with it (verdicts and failures). */
  models: Record<string, number>;
}

const KEY: Record<WaitFigure, Exclude<keyof WaitFigures, 'models'>> = {
  judged: 'judged', opened: 'opened', unsure: 'unsure', missed: 'missed', 'nothing-to-do': 'nothingToDo', failed: 'failed',
};

export function waitFiguresOf(rows: readonly WaitFigureRow[], since: string, today: string): WaitFigures {
  const out: WaitFigures = { judged: 0, opened: 0, unsure: 0, missed: 0, nothingToDo: 0, failed: 0, models: {} };
  for (const r of rows) {
    if (r.day < since || r.day > today) continue;
    out[KEY[r.figure]] += r.n;
    if (r.figure === 'judged' || r.figure === 'failed') out.models[r.model] = (out.models[r.model] ?? 0) + r.n;
  }
  return out;
}

export type MarkMissedWaitResult = { ok: true; counted: boolean } | { ok: false; error: string };

/** The line of a wait the human opened himself: the model said nothing about it. */
export const MISSED_WAIT_LINE = 'Lire le dernier message de cet agent';
