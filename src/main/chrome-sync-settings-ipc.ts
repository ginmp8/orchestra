// #1162 — the synchro Chrome's settings channels, the window's way in (`orchestra chrome-sync …` calls the same service, #1187). Not in the generic
// api-handlers table: the file is the app's own. Electron-free: `ipc` is injected.
import type { ChromeSyncResult } from '../shared/types';
import type { ChromeSyncSettingsService } from './chrome-sync-settings.ts';

export function registerChromeSyncSettingsIpc(deps: {
  ipc: { handle(channel: string, fn: (...args: any[]) => unknown): void };
  service: ChromeSyncSettingsService;
  log: { error(msg: string, err?: unknown): void };
}): void {
  const { ipc, service, log } = deps;

  const write = (channel: string, fn: (arg: unknown) => ChromeSyncResult) =>
    ipc.handle(channel, (arg: unknown) => {
      try {
        return fn(arg);
      } catch (err) {
        log.error(`chrome-sync: ${channel} failed`, err);
        return { ok: false, reason: 'failed', message: err instanceof Error ? err.message : String(err), view: service.view() };
      }
    });

  ipc.handle('chromeSync:state', () => service.view());
  write('chromeSync:setEnabled', (on) => service.setEnabled(on));
  write('chromeSync:exclude', (site) => service.exclude(site));
  write('chromeSync:include', (site) => service.include(site));
}
