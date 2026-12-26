// #1206: the daemon's « Relancer » (phone, CLI) is the whole of Orchestra: the open window is asked to relaunch ITSELF (it holds its own
// installed image and desktop), then the daemon relaunches. No window attached = none is asked, none is opened. Electron-free.
import { ClientCallError, requestClient } from './hostd-reverse-call.ts';
import { WINDOW_RELAUNCH_METHOD } from '../shared/window-relaunch.ts';
import type { RelaunchOpts, RelaunchResult } from './app-relaunch.ts';

/** Under the phone's 15 s relay: the window answers before it quits, so this only runs out on a frozen one. */
const ASK_TIMEOUT_MS = 6_000;

/** `window` = the open window that could NOT be relaunched; `warning` says so in words (the CLI prints it, the phone shows it). */
export type EverythingResult = RelaunchResult & { warning?: string; window?: { version: string; error: string } };

let attachedWindow: () => { build: string | null } | null = () => null;
/** hostd-host.ts, once: the attached app as the attach server sees it. */
export function bindAttachedWindow(fn: () => { build: string | null } | null): void {
  attachedWindow = fn;
}

export function runningVersions(daemon: string): { daemon: string; window: string | null } {
  const w = attachedWindow();
  return { daemon, window: w ? (w.build ?? '?') : null };
}

/** null = the window relaunches (or there is nothing to move: already current, or gone). */
async function askWindow(o: RelaunchOpts, request: typeof requestClient, timeoutMs: number): Promise<NonNullable<EverythingResult['window']> | 'current' | null> {
  const w = attachedWindow();
  if (!w) return 'current';
  const kept = (error: string) => ({ version: w.build ?? '?', error });
  try {
    const r = (await request(WINDOW_RELAUNCH_METHOD, { requireUpdate: o.requireUpdate, by: o.by }, { timeoutMs })) as Partial<RelaunchResult> | null;
    if (r?.ok) return null;
    if (r?.code === 'no-update') return 'current';
    return kept(r?.error ?? 'elle n’a pas su dire pourquoi');
  } catch (e) {
    if (!(e instanceof ClientCallError)) return kept(e instanceof Error ? e.message : String(e));
    if (e.code === 'no-client') return 'current';
    if (e.code === 'timeout') return kept('elle ne répond pas');
    if (/no handler/.test(e.message)) return kept('sa version ne sait pas se relancer à distance');
    return kept(e.message);
  }
}

export async function relaunchEverything(
  o: RelaunchOpts,
  d: { self(o: RelaunchOpts): RelaunchResult; request?: typeof requestClient; askTimeoutMs?: number; log?(m: string): void },
): Promise<EverythingResult> {
  const asked = await askWindow(o, d.request ?? requestClient, d.askTimeoutMs ?? ASK_TIMEOUT_MS);
  const own = d.self(o);
  if (asked === 'current') return own;
  // the window moved: a daemon that was already current is not a failure
  if (asked === null) return !own.ok && own.code === 'no-update' ? { ok: true } : own;
  const still = `la fenêtre de l’ordinateur tourne toujours en v${asked.version} (${asked.error}) — relance-la sur l’ordinateur`;
  d.log?.(`relaunch (${o.by}): the window stays on v${asked.version}: ${asked.error}`);
  if (own.ok) return { ok: true, warning: still, window: asked };
  return { ...own, error: `${own.error ?? 'le daemon n’a pas été relancé'} ; ${still}`, window: asked };
}
