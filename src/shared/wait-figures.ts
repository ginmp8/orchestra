// #1137 — the judge's error count in the feature report: day × figure × model. A row holds no message, no line, no workspace.

export const WAIT_FIGURE_FEATURE = 'waiting-list';

export const WAIT_FIGURES = ['judged', 'opened', 'unsure', 'missed', 'missed-not-model', 'nothing-to-do', 'failed'] as const;
export type WaitFigure = (typeof WAIT_FIGURES)[number];

export interface WaitFigureRow {
  day: string;
  figure: WaitFigure;
  model: string;
  n: number;
}

/** What one model did and got wrong. */
export interface ModelWaitFigures {
  /** Turns that got a verdict. */
  judged: number;
  /** Waits in words the judge opened. */
  opened: number;
  unsure: number;
  /** « Il m'attendait » on a turn the judge read and called finished. */
  missed: number;
  /** « Rien à faire » on a wait in words the judge opened: a possible wrong alert. */
  nothingToDo: number;
  /** Calls that gave no verdict. */
  failed: number;
}

export interface WaitFigures extends ModelWaitFigures {
  /** « Il m'attendait » that is no model's error: the turn was not judged, or the judge had listed it. */
  missedNotModel: number;
  models: Record<string, ModelWaitFigures>;
}

const KEY: Record<Exclude<WaitFigure, 'missed-not-model'>, keyof ModelWaitFigures> = {
  judged: 'judged', opened: 'opened', unsure: 'unsure', missed: 'missed', 'nothing-to-do': 'nothingToDo', failed: 'failed',
};

const zero = (): ModelWaitFigures => ({ judged: 0, opened: 0, unsure: 0, missed: 0, nothingToDo: 0, failed: 0 });

export function waitFiguresOf(rows: readonly WaitFigureRow[], since: string, today: string): WaitFigures {
  const out: WaitFigures = { ...zero(), missedNotModel: 0, models: {} };
  for (const r of rows) {
    if (r.day < since || r.day > today) continue;
    if (r.figure === 'missed-not-model') {
      out.missedNotModel += r.n;
      continue;
    }
    out[KEY[r.figure]] += r.n;
    (out.models[r.model] ??= zero())[KEY[r.figure]] += r.n;
  }
  return out;
}

export type MarkMissedWaitResult = { ok: true; counted: boolean } | { ok: false; error: string };

/** The line of a wait the human opened himself: the model said nothing about it. */
export const MISSED_WAIT_LINE = 'Lire le dernier message de cet agent';
