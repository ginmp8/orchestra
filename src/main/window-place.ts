// #1206: the window's half of « comes back on the same desktop, without taking the focus ». Sway only (its IPC is the one way an app
// can choose a workspace under Wayland); elsewhere the new window is just shown inactive.
import { execFile } from 'node:child_process';
import { swayPlaceCommands, swayPlaceOf, type RelaunchPlace } from '../shared/window-relaunch.ts';

/** `swaymsg <args>` → stdout, or null (no sway, no swaymsg, an error): placing the window is never worth failing a relaunch or a start. */
function swaymsg(args: string[]): Promise<string | null> {
  if (!process.env.SWAYSOCK) return Promise.resolve(null);
  return new Promise((resolve) => execFile('swaymsg', args, { timeout: 2000, maxBuffer: 8 * 1_048_576 }, (e, out) => resolve(e ? null : out)));
}

/** Where the window of this process is, before it quits. */
export async function captureRelaunchPlace(pid: number = process.pid): Promise<RelaunchPlace> {
  const out = await swaymsg(['-t', 'get_tree']);
  try {
    return { workspace: out ? swayPlaceOf(JSON.parse(out), pid) : null };
  } catch {
    return { workspace: null };
  }
}

/** In the NEW process, before its window maps. */
export async function applyRelaunchPlace(place: RelaunchPlace, pid: number = process.pid): Promise<void> {
  for (const command of swayPlaceCommands(place, pid)) await swaymsg(['--', command]);
}
