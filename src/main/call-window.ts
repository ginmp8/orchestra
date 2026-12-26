// #1187 (ADR 0016) — the daemon's half of a window verb: a `/call` whose method is a window action is forwarded to the ONE attached app
// (hostd-reverse-call.ts), which runs the same function its window calls. With no app, what the daemon itself holds (profile records, the synchro
// Chrome's settings) is served here; anything else is refused in one line. Runs AFTER the caller + target are resolved and journaled like any /call.
import { registerCallOverride, type CallRefusalCtx } from './call-route-host.ts';
import { ClientCallError, requestClient } from './hostd-reverse-call.ts';
import { isFrontendOnlyMethod } from '../shared/host-api-split.ts';
import { WINDOW_CALL_METHOD, WINDOW_CALL_TIMEOUT_MS, type WindowCallReply } from '../shared/window-verbs.ts';

export interface CallWindowDeps {
  request?: typeof requestClient;
  /** Serves the verb with no app, or null = it needs the window. Bound by hostd-host.ts. */
  fallback?(method: string, args: readonly unknown[]): Promise<WindowCallReply> | null;
  /** An archived workspace has no panel any more: a command must not bring one back. */
  isArchived?(wsId: string): boolean;
  timeoutMs?: number;
}

const bound: Pick<CallWindowDeps, 'fallback' | 'isArchived'> = {};
/** hostd-host.ts, once: what the daemon can do alone, and which workspaces are archived. */
export function bindCallWindow(d: Pick<CallWindowDeps, 'fallback' | 'isArchived'>): void {
  Object.assign(bound, d);
}

const NEEDS_LIVE_WORKSPACE = new Set([
  'browserShow', 'browserHide', 'browserNavigate', 'browserBack', 'browserForward', 'browserReload', 'browserTabNew', 'browserTabActivate',
  'browserTabClose', 'browserDesignArm', 'browserDesignDisarm', 'browserDesignPoll', 'browserState',
]);

export async function callWindow(ctx: Pick<CallRefusalCtx, 'method' | 'args' | 'target'>, deps: CallWindowDeps = bound): Promise<WindowCallReply | null> {
  if (!isFrontendOnlyMethod(ctx.method)) return null;
  if (ctx.target && NEEDS_LIVE_WORKSPACE.has(ctx.method) && (deps.isArchived ?? bound.isArchived)?.(ctx.target)) {
    return { ok: false, error: 'that workspace is archived (orchestra workspace unarchive brings it back)' };
  }
  try {
    const reply = await (deps.request ?? requestClient)(WINDOW_CALL_METHOD, { method: ctx.method, args: ctx.args }, { timeoutMs: deps.timeoutMs ?? WINDOW_CALL_TIMEOUT_MS });
    const r = reply as Partial<WindowCallReply> | null;
    if (r && r.ok === true) return { ok: true, result: (r as { result?: unknown }).result ?? null };
    if (r && r.ok === false) return { ok: false, error: String((r as { error?: unknown }).error ?? 'refused') };
    return { ok: false, error: 'the Orchestra app answered with something that is not a reply — update the app' };
  } catch (e) {
    if (e instanceof ClientCallError && e.code === 'no-client') {
      const alone = (deps.fallback ?? bound.fallback)?.(ctx.method, ctx.args);
      if (alone) return alone;
    }
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

let registered = false;
export function registerWindowOverrides(): void {
  if (registered) return;
  registered = true;
  registerCallOverride((ctx) => callWindow(ctx));
}
registerWindowOverrides();
