// #1137 — the model that judges a turn end (« T'attend »): the human's choice, Haiku 5.5 by default. Pure.
import { MODEL_CHOICES } from '../renderer/components/agent/model-util.ts';
import { JUDGE_MODEL } from './wait-judge.ts';

export const DEFAULT_JUDGE_MODEL: string = JUDGE_MODEL;

/** What Claude Code accepts short, beside the full ids of the switcher's list. */
export const JUDGE_MODEL_ALIASES: readonly string[] = ['haiku', 'sonnet', 'opus', 'fable'];

export const JUDGE_MODEL_IDS: readonly string[] = [...MODEL_CHOICES.map((m) => m.value), ...JUDGE_MODEL_ALIASES];

export const isKnownJudgeModel = (model: string): boolean => JUDGE_MODEL_IDS.includes(model);

/** The reason an unknown model is refused; the window and the CLI show it as is. */
export const unknownJudgeModel = (model: string): string =>
  `unknown model "${model}" for the judge — one of: ${JUDGE_MODEL_IDS.join(', ')}`;

/** What the store holds → the model to call (absent or no longer known → the default). */
export const judgeModelOf = (stored: unknown): string => (typeof stored === 'string' && isKnownJudgeModel(stored) ? stored : DEFAULT_JUDGE_MODEL);
