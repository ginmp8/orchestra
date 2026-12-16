// #462 — the app is only a client. At start, when no live host holds the lock, it starts the daemon (the systemd user unit, installed when absent; else the detached foreground
// mode of #460) and attaches to it; with nothing it may start it shows a one-line prompt instead of hosting. Pure: src/main/hostd-autostart.ts runs it.
export interface AppDaemonStartInput {
  platform: string;
  /** What `peekHostRole('app')` says: 'host' = the lock is free (no daemon), 'client' = a live host holds it, 'exit' = refused. */
  lockVerdict: 'host' | 'client' | 'exit';
  noAutostart: boolean;
  /** ORCHESTRA_HOME set to anything but the default home (a rig, a dev instance): never install / start the user's real unit for it — the foreground mode serves it. */
  customHome: boolean;
  /** The AppImage path the unit runs ('' in dev / a distro package). */
  appImage: string;
  userSystemd: boolean;
  unit: 'ours' | 'foreign' | 'none';
}
export type AppDaemonStart = { start: 'unit'; install: boolean } | { start: 'foreground' } | { start: false; why: string };

export function decideAppDaemonStart(i: AppDaemonStartInput): AppDaemonStart {
  if (i.lockVerdict !== 'host') return { start: false, why: `a host already holds the lock (${i.lockVerdict})` };
  if (i.noAutostart) return { start: false, why: 'ORCHESTRA_NO_AUTOSTART=1' };
  if (i.customHome || i.platform !== 'linux' || !i.appImage || !i.userSystemd || i.unit === 'foreign') return { start: 'foreground' };
  return { start: 'unit', install: i.unit === 'none' };
}
