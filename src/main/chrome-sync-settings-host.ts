// #1162 — the Electron wiring of the synchro Chrome's settings. Called ONCE from index.ts (app role only).
import { ipcMain } from 'electron';
import path from 'node:path';
import { runChromeSyncPass, chromeSyncStatus } from './chrome-sync';
import { createChromeSyncSettingsService, createChromeSyncSettingsStore } from './chrome-sync-settings.ts';
import { registerChromeSyncSettingsIpc } from './chrome-sync-settings-ipc.ts';
import type { ProfileIpcEvent } from './browser-profiles-ipc.ts';
import { log } from './logger';
import { platform } from './platform';

/** The one settings file, also read by every pass. */
export const chromeSyncSettingsStore = createChromeSyncSettingsStore(() =>
  path.join(platform.getUserDataDir(), 'orchestra', 'chrome-sync.json'),
);

export function initChromeSyncSettings(getMainWebContentsId: () => number | null): void {
  registerChromeSyncSettingsIpc({
    ipc: { handle: (channel, fn) => ipcMain.handle(channel, (e, ...args) => fn(e as unknown as ProfileIpcEvent, ...args)) },
    getMainWebContentsId,
    service: createChromeSyncSettingsService({
      store: chromeSyncSettingsStore,
      runPass: runChromeSyncPass,
      status: chromeSyncStatus,
      warn: (m, e) => log.warn(m, e),
    }),
    log: { warn: (m) => log.warn(m), error: (m, e) => log.error(m, e) },
  });
}
