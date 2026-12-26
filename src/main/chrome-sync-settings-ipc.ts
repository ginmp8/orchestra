// #1162 — the ONLY way to change the synchro Chrome's settings: these channels, refused to any sender that is not the
// app's own window. Not in the generic api-handlers table, no CLI verb, no socket / phone / Slack route (as the
// profile channels, browser-profiles-ipc.ts). Electron-free: `ipc` is injected.
import { isHumanProfileCaller } from '../shared/browser-profile.ts';
import type { ChromeSyncResult } from '../shared/types';
import type { ChromeSyncSettingsService } from './chrome-sync-settings.ts';
import type { ProfileIpcEvent, ProfileIpcLog } from './browser-profiles-ipc.ts';

export function registerChromeSyncSettingsIpc(deps: {
  ipc: { handle(channel: string, fn: (e: ProfileIpcEvent, ...args: any[]) => unknown): void };
  getMainWebContentsId: () => number | null;
  service: ChromeSyncSettingsService;
  log: ProfileIpcLog;
}): void {
  const { ipc, service, log } = deps;

  const write = (channel: string, fn: (arg: unknown) => ChromeSyncResult) =>
    ipc.handle(channel, (e, arg: unknown) => {
      const fromMainFrame = e.senderFrame != null && e.senderFrame === e.sender?.mainFrame;
      if (!isHumanProfileCaller({ senderId: e.sender?.id, mainId: deps.getMainWebContentsId(), senderIsMainFrame: fromMainFrame })) {
        log.warn(`chrome-sync: ${channel} refused — sender ${e.sender?.id ?? '?'} is not the app window`);
        return { ok: false, reason: 'not-human', message: 'The Chrome sync can only be changed from the Orchestra window.', view: service.view() };
      }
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
