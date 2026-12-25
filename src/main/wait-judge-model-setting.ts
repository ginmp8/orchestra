// #1137 — the judging model: read at every call (no restart), written only when the model is known.
import { isKnownJudgeModel, judgeModelOf, unknownJudgeModel } from '../shared/wait-judge-model.ts';
import { store } from './store.ts';

export const getWaitJudgeModel = (): string => judgeModelOf(store.getWaitJudgeModel());

export async function setWaitJudgeModel(next: unknown): Promise<string> {
  const model = typeof next === 'string' ? next.trim() : '';
  if (!isKnownJudgeModel(model)) throw new Error(unknownJudgeModel(String(next)));
  await store.setWaitJudgeModel(model);
  return model;
}
