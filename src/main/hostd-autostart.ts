// #461 — runs decideAppDaemonStart (shared/app-daemon-start.ts) at the app's start, BEFORE acquireHostRole: start the unit, then wait (sync, before `ready`)
// until the daemon holds the host lock. A failure or a timeout leaves the lock free and the app hosts itself, as before the switch.
import os from 'node:os';
import path from 'node:path';
import { decideAppDaemonStart } from '../shared/app-daemon-start';
import { hasUserSystemd, hostdUnitInstalled, installHostdUnit, startHostdUnit } from './hostd-unit';
import { peekHostRole, type HostLockDeps } from './host-lock';
import type { FleetHost } from '../shared/fleet-host';

export function startDaemonBeforeHosting(o: { fleetHost: FleetHost; appImage: string; lockDeps: HostLockDeps; log: (l: string) => void; waitMs?: number }): boolean {
  const env = process.env;
  const d = decideAppDaemonStart({
    platform: process.platform,
    fleetHost: o.fleetHost,
    lockVerdict: peekHostRole('app', o.lockDeps),
    noAutostart: env.ORCHESTRA_NO_AUTOSTART === '1',
    customHome: !!env.ORCHESTRA_HOME?.trim() && path.resolve(env.ORCHESTRA_HOME.trim()) !== path.join(os.homedir(), '.orchestra'),
    appImage: o.appImage,
    userSystemd: process.platform === 'linux' && hasUserSystemd(),
    unit: hostdUnitInstalled(env),
  });
  if (!d.start) {
    if (o.fleetHost === 'daemon') o.log(`daemon autostart skipped: ${d.why} — the app hosts`);
    return false;
  }
  const pin: Record<string, string> = {};
  for (const k of ['HOME', 'SHELL', 'ORCHESTRA_HOME'] as const) if (env[k]?.trim()) pin[k] = env[k]!.trim();
  const r = d.install ? installHostdUnit({ exec: o.appImage, args: [], env: pin }, { start: true }) : startHostdUnit();
  if (!r.ok) {
    o.log(`daemon autostart failed (${d.install ? 'install' : 'start'}): ${r.error} — the app hosts`);
    return false;
  }
  const deadline = Date.now() + (o.waitMs ?? 45_000);
  const nap = new Int32Array(new SharedArrayBuffer(4));
  while (Date.now() < deadline) {
    if (peekHostRole('app', o.lockDeps) === 'client') {
      o.log(`daemon started (${d.install ? 'unit installed' : 'unit'}) and holds the host lock — this app attaches as its client`);
      return true;
    }
    Atomics.wait(nap, 0, 0, 250);
  }
  o.log('daemon started but did not take the host lock in time — the app hosts');
  return false;
}
