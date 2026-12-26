// #1162 — the Electron wiring of the synchro Chrome's settings. Called ONCE from index.ts (app role only).
import { ipcMain } from 'electron';
import path from 'node:path';
import { runChromeSyncPass, chromeSyncStatus } from './chrome-sync';
import { createChromeSyncSettingsService, createChromeSyncSettingsStore, type ChromeSyncSettingsService } from './chrome-sync-settings.ts';
import { registerChromeSyncSettingsIpc } from './chrome-sync-settings-ipc.ts';
import { log } from './logger';
import { platform } from './platform';

/** The one settings file, also read by every pass. */
export const chromeSyncSettingsStore = createChromeSyncSettingsStore(() =>
  path.join(platform.getUserDataDir(), 'orchestra', 'chrome-sync.json'),
);

export function initChromeSyncSettings(): ChromeSyncSettingsService {
  const service = createChromeSyncSettingsService({
    store: chromeSyncSettingsStore,
    runPass: runChromeSyncPass,
    status: chromeSyncStatus,
    warn: (m, e) => log.warn(m, e),
  });
  registerChromeSyncSettingsIpc({
    ipc: { handle: (channel, fn) => ipcMain.handle(channel, (_e, ...args) => fn(...args)) },
    service,
    log: { error: (m, e) => log.error(m, e) },
  });
  return service; // #1187: `orchestra chrome-sync …` calls the same service
}
