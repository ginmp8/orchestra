// #1187 (ADR 0016: every action of the app has a command) — the pure half of the commands the ATTACHED APP serves: what crosses the daemon ↔ app link, the
// orders the app passes on to its window, and the reading of a handler's answer as a refusal. Electron-free.
import type { BrowserProfile } from './types';
import type { DesignPick } from './design-mode';

/** The one method the app answers for every window verb: `{method, args}` → {@link WindowCallReply}. */
export const WINDOW_CALL_METHOD = 'window.call';
/** App main → renderer (push) and renderer → app main (invoke). */
export const WINDOW_COMMAND_PUSH = 'window:command';
export const WINDOW_COMMAND_REPLY = 'window:commandReply';

/** The longest a window verb takes (profile delete waits for views to close; a design pick takes a screenshot). */
export const WINDOW_CALL_TIMEOUT_MS = 30_000;
/** A window that does not answer an order this fast is not there (loading, frozen). */
export const WINDOW_COMMAND_TIMEOUT_MS = 8_000;

export type WindowCallReply = { ok: true; result: unknown } | { ok: false; error: string };

export type WindowCommand =
  | { kind: 'panel'; wsId: string; open: boolean }
  | { kind: 'panel-open'; wsId: string }
  | { kind: 'design'; wsId: string; armed: boolean }
  | { kind: 'design-picked'; wsId: string; pick: DesignPick }
  | { kind: 'refresh'; what: 'browser-profiles' }
  | { kind: 'prefs-get' }
  | { kind: 'prefs-set'; key: string; value: string | number };

export interface WindowCommandEnvelope { id: number; command: WindowCommand }
export interface WindowCommandReply { ok: boolean; result?: unknown; error?: string }

/** The window's own preferences (they live in its localStorage): `settings set ui.…`. */
export interface WindowPrefs {
  sound: string;
  sidebar: { font: number; rowH: number; gap: number };
  transcript: { font: number; col: number };
  voiceDictionary: string;
}

/** A handler's answer that says it did NOT do what was asked → the reason, in the words the window shows; else null. */
export function windowFailure(method: string, result: unknown): string | null {
  if (method === 'answerBlocNavigation' && result === 'stale') return 'no such pending link (already answered, or expired)';
  if (!result || typeof result !== 'object') return null;
  const r = result as { ok?: unknown; message?: unknown; error?: unknown; reason?: unknown };
  if (r.ok !== false) return null;
  for (const v of [r.message, r.error, r.reason]) if (typeof v === 'string' && v) return v;
  return 'refused';
}

/** What the CLI names a profile by (its id, or its name) → the id the window's handlers take. Unknown = passed through, so the SERVICE refuses it in the window's words. */
export function profileIdFor(ref: string, profiles: readonly BrowserProfile[]): string {
  if (profiles.some((p) => p.id === ref)) return ref;
  const byName = profiles.filter((p) => p.name.toLowerCase() === ref.trim().toLowerCase());
  return byName.length === 1 ? byName[0].id : ref;
}

/** `ephemeral` (navigation éphémère) is `null` for the service. */
export const attachTargetFor = (ref: string, profiles: readonly BrowserProfile[]): string | null =>
  ref.trim().toLowerCase() === 'ephemeral' ? null : profileIdFor(ref, profiles);
