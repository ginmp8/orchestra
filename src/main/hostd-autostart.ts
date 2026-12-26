// #462 — the app hosts NOTHING. At start, BEFORE it attaches: with no live host it starts the daemon (decideAppDaemonStart, shared/app-daemon-start.ts): the systemd user unit, or the
// detached foreground mode (#460) for a rig / dev / no-systemd home — then waits (sync, before `ready`) until the daemon holds the host lock. No daemon → `{ ok: false, why }`: the
// caller shows ONE line and exits; there is no fallback that hosts in this process.
import os from 'node:os';
import path from 'node:path';
import { decideAppDaemonStart } from '../shared/app-daemon-start';
import { awaitHost } from '../shared/window-relaunch';
import { hasUserSystemd, hostdUnitInstalled, installHostdUnit, startHostdUnit } from './hostd-unit';
import { peekHostRole, type HostLockDeps } from './host-lock';
import { startForegroundHost } from '../cli/ensure-hostd';

/** `owned` = the foreground daemon of a rig / dev home (non-default ORCHESTRA_HOME): the app stops it at its own quit, as it stopped its in-app host before #462. The default home's daemon outlives the app. */
export type DaemonForApp = { ok: true; started: 'live' | 'unit' | 'foreground'; owned?: import('node:child_process').ChildProcess } | { ok: false; why: string };

/** `command` = the binary the foreground daemon runs (`undefined` = the one `resolveHostdCommand` finds). */
export function ensureDaemonForApp(o: { appImage: string; lockDeps: HostLockDeps; log: (l: string) => void; command?: { exec: string; args: string[] }; waitMs?: number; expectHostMs?: number }): DaemonForApp {
  const env = process.env;
  const nap = new Int32Array(new SharedArrayBuffer(4));
  // #1206: `expectHostMs` = a restarting daemon relaunched this window: starting one now would race it
  const verdict = awaitHost(() => peekHostRole('app', o.lockDeps), (v) => v === 'client', o.expectHostMs ?? 0, Date.now, () => void Atomics.wait(nap, 0, 0, 250));
  if (verdict === 'client') return { ok: true, started: 'live' };
  const d = decideAppDaemonStart({
    platform: process.platform,
    lockVerdict: verdict,
    noAutostart: env.ORCHESTRA_NO_AUTOSTART === '1',
    customHome: !!env.ORCHESTRA_HOME?.trim() && path.resolve(env.ORCHESTRA_HOME.trim()) !== path.join(os.homedir(), '.orchestra'),
    appImage: o.appImage,
    userSystemd: process.platform === 'linux' && hasUserSystemd(),
    unit: hostdUnitInstalled(env),
  });
  if (d.start === false) return { ok: false, why: `no daemon is running and none was started (${d.why})` };
  const pin: Record<string, string> = {};
  for (const k of ['HOME', 'SHELL', 'ORCHESTRA_HOME'] as const) if (env[k]?.trim()) pin[k] = env[k]!.trim();
  const how = d.start === 'unit' ? (d.install ? 'unit installed' : 'unit') : 'foreground';
  const customHome = !!env.ORCHESTRA_HOME?.trim() && path.resolve(env.ORCHESTRA_HOME.trim()) !== path.join(os.homedir(), '.orchestra');
  const r: { ok: boolean; error?: string; child?: import('node:child_process').ChildProcess } = d.start === 'unit' ? (d.install ? installHostdUnit({ exec: o.appImage, args: [], env: pin }, { start: true }) : startHostdUnit()) : startForegroundHost(env, o.command, { owned: customHome });
  if (!r.ok) return { ok: false, why: `no daemon is running and starting it failed (${how}): ${r.error ?? 'unknown error'}` };
  const deadline = Date.now() + (o.waitMs ?? 45_000);
  while (Date.now() < deadline) {
    if (peekHostRole('app', o.lockDeps) === 'client') {
      o.log(`daemon started (${how}) and holds the host lock — this app attaches as its client`);
      return { ok: true, started: d.start, owned: r.child };
    }
    Atomics.wait(nap, 0, 0, 250);
  }
  return { ok: false, why: `the daemon was started (${how}) but did not take the host lock in ${Math.round((o.waitMs ?? 45_000) / 1000)} s` };
}
