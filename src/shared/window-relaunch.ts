// #1206: relaunching the OPEN WINDOW from the daemon (phone, CLI). Pure: the wire method, and where the new window goes under sway.

/** Host → app request (reverse call): `{requireUpdate, by}` → the window's `RelaunchResult`. A window older than #1206 has no handler. */
export const WINDOW_RELAUNCH_METHOD = 'app.relaunch';

/** Set on a relaunch asked from outside the computer: the new window must not take the focus, and goes back to `workspace`. */
export const RELAUNCH_PLACE_ENV = 'ORCHESTRA_RELAUNCH_PLACE';

export interface RelaunchPlace { workspace: string | null }

export const serializeRelaunchPlace = (p: RelaunchPlace): string => JSON.stringify(p);

/** null = an ordinary start. Set but unreadable = still a remote relaunch, with no workspace to go back to. */
export function parseRelaunchPlace(text: string | undefined): RelaunchPlace | null {
  if (!text) return null;
  try {
    const ws = (JSON.parse(text) as { workspace?: unknown }).workspace;
    return { workspace: typeof ws === 'string' ? ws : null };
  } catch {
    return { workspace: null };
  }
}

interface SwayNode { type?: string; name?: string; pid?: number; nodes?: SwayNode[]; floating_nodes?: SwayNode[] }

/** The name of the workspace (`swaymsg -t get_tree`) that holds the window of `pid`. */
export function swayPlaceOf(tree: unknown, pid: number, workspace: string | null = null): string | null {
  const n = tree as SwayNode | null;
  if (!n || typeof n !== 'object') return null;
  const here = n.type === 'workspace' ? (n.name ?? null) : workspace;
  if (n.pid === pid) return here;
  for (const child of [...(n.nodes ?? []), ...(n.floating_nodes ?? [])]) {
    const found = swayPlaceOf(child, pid, here);
    if (found !== null) return found;
  }
  return null;
}

/** The sway rules for the window `pid` is about to map: never focused, on its old workspace. A name sway would read as syntax is dropped. */
export function swayPlaceCommands(place: RelaunchPlace, pid: number): string[] {
  const match = `[pid=${pid}]`;
  const out = [`no_focus ${match}`];
  const ws = place.workspace;
  if (ws === '__i3_scratch') out.push(`for_window ${match} move scratchpad`);
  else if (ws && !/["\\;,\n\r]/.test(ws)) out.push(`assign ${match} workspace "${ws}"`);
  return out;
}

/** `peek` until it reads live, for at most `ms`: a window the daemon relaunched starts while that daemon restarts. */
export function awaitHost<V>(peek: () => V, isLive: (v: V) => boolean, ms: number, now: () => number, nap: () => void): V {
  let v = peek();
  for (const end = now() + ms; !isLive(v) && now() < end; v = peek()) nap();
  return v;
}
