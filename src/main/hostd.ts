// #456 / ADR 0013 — `ORCHESTRA_ROLE=hostd`: the SAME packaged binary with no window runs the fleet host. The lock + the host list are #455's (host-lock.ts, host-services.ts);
// this file is the daemon's own: the live-listener precheck, the socket-bound wait and the SIGTERM path. Keepers detach on stop (they outlive it).
import fs from 'node:fs';
import { app } from 'electron';
import { probeSocket } from '../shared/socket-probe';
import { log } from './logger';
import { getHookSocketPath, hostSocketPath } from './hooks-server';
import { currentHostLockDeps, releaseHostLock } from './host-lock';
import { setAppQuitting } from './keeper-client';
import * as appUpdateHost from './app-update-host';
import { wireHostdUnitRestartFrom } from './hostd-unit';
import { hostBootSweeps, hostPostBoot, hostPreBoot, loadHostState, startHostServices, startRepoSync, stopHostServices } from './host-services';
import { startHostdAttachServer, stopHostdAttachServer } from './hostd-host';

/** Exit codes of a daemon that did not become the host: 0 = another host holds the lock (benign, a unit must not restart-loop on it); 3 = the socket bind was refused. */
export const HOSTD_EXIT = { lockHeld: 0, socketRefused: 3 } as const;

const SOCKET_BOUND_TIMEOUT_MS = 20_000;

async function socketBound(): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < SOCKET_BOUND_TIMEOUT_MS) {
    if (getHookSocketPath()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

/** Before the host list runs (the lock is ours): a live listener on the socket ⇒ exit; a signal asks the app to quit. False = the process is exiting, run nothing. */
export async function hostdPreflight(): Promise<boolean> {
  // A host that predates the lock (an app of an older build) holds the socket but wrote no record: never start services beside a live listener.
  if ((await probeSocket(hostSocketPath())) !== 'dead' && fs.existsSync(hostSocketPath())) {
    log.warn(`hostd: ${hostSocketPath()} has a live listener (or cannot be proven stale) — not starting a second host`);
    releaseHostLock(currentHostLockDeps());
    app.exit(HOSTD_EXIT.socketRefused);
    return false;
  }
  // No window → no `window-all-closed`: a signal asks the app to quit (before-quit detaches the keepers + stops the services, `quit` frees the lock).
  const stop = (why: string): void => {
    log.info(`hostd: ${why} — detaching keepers and stopping`);
    setAppQuitting();
    setTimeout(() => { releaseHostLock(currentHostLockDeps()); app.exit(0); }, 10_000).unref();
    app.quit();
  };
  process.once('SIGTERM', () => stop('SIGTERM'));
  process.once('SIGINT', () => stop('SIGINT'));
  return true;
}

/** After `startHostServices`: the host is only the host once the hooks socket is ours. False = the bind was refused (a live listener holds it) and the process is exiting. */
export async function hostdSocketBound(): Promise<boolean> {
  if (await socketBound()) return true;
  log.error('hostd: the hooks socket did not bind (a live listener holds it, or the bind failed) — not the host; exiting');
  releaseHostLock(currentHostLockDeps());
  app.exit(HOSTD_EXIT.socketRefused);
  return false;
}

/** The frozen entry (#456): the windowless role's whole boot after the lock is ours — the host list and nothing else. Needs the Electron main (host-services imports it). */
export async function runHostd(opts: { afterSocketBound?: () => Promise<void> } = {}): Promise<void> {
  if (!(await hostdPreflight())) return;
  await loadHostState();
  await startHostServices();
  if (!(await hostdSocketBound())) return;
  await opts.afterSocketBound?.(); // #457: the attach server of the app client
  wireHostdUnitRestartFrom(appUpdateHost); // #846 point: a relaunch under systemd = `systemctl --user restart` (KillMode=process keeps the keepers)
  await hostBootSweeps();
  startRepoSync();
}

/** The windowless role's whole boot (index.ts loads this module ONLY for `ORCHESTRA_ROLE=hostd` — the app role never reaches a host start, #462): the host's pre-window steps, the list above, the post-boot steps. */
export async function bootHostd(o: { attachHandlers: ReadonlyMap<string, (event: any, ...args: any[]) => unknown> | null; sealSecrets: boolean }): Promise<void> {
  hostPreBoot();
  await runHostd({
    // #457: the daemon serves its host channels to the attached app once the hooks socket is ours
    afterSocketBound: async () => {
      if (o.attachHandlers) await startHostdAttachServer(o.attachHandlers);
    },
  });
  hostPostBoot(o.sealSecrets);
}

/** The daemon's quit: the attach server, then every host service (keepers detach, they outlive it). */
export function shutdownHostd(): void {
  void stopHostdAttachServer();
  stopHostServices();
}
