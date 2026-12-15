// #461 — the app at start, before it takes the host seat: with `fleetHost: daemon` and no live host, it starts the daemon (the systemd user unit, installed when
// absent) and attaches to it instead of hosting. Any reason not to → the app hosts itself as before. Pure: src/main/hostd-autostart.ts runs it.
export interface AppDaemonStartInput {
  platform: string;
  fleetHost: 'app' | 'daemon';
  /** What the app would get from the host lock right now. */
  lockVerdict: 'host' | 'client' | 'exit';
  noAutostart: boolean;
  /** ORCHESTRA_HOME set to anything but the default home (a rig, a dev instance): never install / start the user's real unit for it. */
  customHome: boolean;
  /** The AppImage path the unit runs ('' in dev / a distro package). */
  appImage: string;
  userSystemd: boolean;
  unit: 'ours' | 'foreign' | 'none';
}
export type AppDaemonStart = { start: true; install: boolean } | { start: false; why: string };

export function decideAppDaemonStart(i: AppDaemonStartInput): AppDaemonStart {
  if (i.fleetHost !== 'daemon') return { start: false, why: "fleetHost is 'app'" };
  if (i.lockVerdict !== 'host') return { start: false, why: `a host already holds the lock (${i.lockVerdict})` };
  if (i.noAutostart) return { start: false, why: 'ORCHESTRA_NO_AUTOSTART=1' };
  if (i.customHome) return { start: false, why: 'a non-default ORCHESTRA_HOME (rig / dev) never drives the user unit' };
  if (i.platform !== 'linux') return { start: false, why: `no daemon unit on ${i.platform}` };
  if (!i.appImage) return { start: false, why: 'not an AppImage (no stable binary for the unit)' };
  if (!i.userSystemd) return { start: false, why: 'no systemd user manager' };
  if (i.unit === 'foreign') return { start: false, why: 'the unit file was not written by Orchestra' };
  return { start: true, install: i.unit === 'none' };
}
