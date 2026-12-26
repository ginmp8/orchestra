// #900 (spec #890, ADR 0016) — the `/call` rows whose CLI words are not the window handler's arguments: the registry's arg types carry no object, so
// `repo set-scripts --setup/--archive` is folded here into the object `setRepoScripts`
// takes, then the SAME `apiHandlers` entry the window calls runs. `repo add` is refused for a relative path (the host's cwd is not the caller's). Imported by api-handlers.ts.
import path from 'node:path';
import { registerCallOverride, type CallRefusalCtx } from './call-route-host.ts';

type Reply = { ok: true; result: unknown } | { ok: false; error: string };

/** The handler arguments the window passes, from the route's built args (`[target?, ...entry args]`, absent optional = null). Pure — call-tools-overrides.test.ts. */
export function adaptToolsCall(method: string, args: readonly unknown[]): { ok: true; args: unknown[] } | { ok: false; error: string } | null {
  const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
  switch (method) {
    case 'addRepo': {
      const p = str(args[0]);
      return p && path.isAbsolute(p) ? null : { ok: false, error: 'repo add: the path must be absolute' };
    }
    case 'setRepoScripts': {
      const [repoPath, setup, archive] = args;
      const scripts: Record<string, string> = {};
      for (const [k, v] of [['setup', setup], ['archive', archive]] as const) if (str(v)) scripts[k] = str(v)!;
      return { ok: true, args: [repoPath, scripts] };
    }
    default:
      return null;
  }
}

const ADAPTED = new Set(['addRepo', 'setRepoScripts']);

async function override(ctx: CallRefusalCtx): Promise<Reply | null> {
  if (!ADAPTED.has(ctx.method)) return null;
  const adapted = adaptToolsCall(ctx.method, ctx.args);
  if (adapted && !adapted.ok) return adapted;
  const { apiHandlers } = await import('./api-handlers.ts'); // lazy: api-handlers imports this module
  const handler = (apiHandlers as unknown as Record<string, (...a: unknown[]) => unknown>)[ctx.method];
  if (typeof handler !== 'function') return { ok: false, error: `the host has no handler for ${ctx.method}` };
  try {
    return { ok: true, result: await handler(...(adapted ? adapted.args : ctx.args)) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

let registered = false;
export function registerToolsOverrides(): void {
  if (registered) return;
  registered = true;
  registerCallOverride(override);
}
registerToolsOverrides();
