// #351 — the delay before the host gives a forgotten Congé, a live setting (read at every pass, 0 = off).
import { store } from './store.ts';
import { congeDelayError, normalizeCongeDelayHours } from '../shared/conge-auto.ts';

export type SetCongeDelayResult = { ok: true; hours: number } | { ok: false; error: string };

export function getCongeDelayHours(): number {
  return normalizeCongeDelayHours(store.getCongeDelayHours());
}

/** Validate then persist; an invalid value writes nothing. */
export async function setCongeDelayHours(next: unknown): Promise<SetCongeDelayResult> {
  const error = congeDelayError(next);
  if (error) return { ok: false, error };
  await store.setCongeDelayHours(next as number);
  return { ok: true, hours: getCongeDelayHours() };
}
