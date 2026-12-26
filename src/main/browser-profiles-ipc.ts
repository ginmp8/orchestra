// Profils navigateur (#400) — the IPC surface, the window's way in (`orchestra profile …` calls the same service, #1187: every action of the app has a
// command, ADR 0016). Electron-free (the `ipcMain` is injected). These channels are NOT in the generic api-handlers table: the partitions are the app's.
import type { BrowserProfileResult } from '../shared/types';
import type { BrowserProfilesService } from './browser-profiles.ts';

export const BROWSER_PROFILE_IPC_CHANNELS: ReadonlyArray<{ channel: string; writes: boolean; what: string }> = [
  { channel: 'browserProfiles:list', writes: false, what: 'the profiles on record' },
  { channel: 'browserProfiles:create', writes: true, what: 'create a profile' },
  { channel: 'browserProfiles:rename', writes: true, what: 'rename a profile' },
  { channel: 'browserProfiles:delete', writes: true, what: 'delete a profile (detach, reload ephemeral, clear storage)' },
  { channel: 'browser:profileAttach', writes: true, what: 'attach / switch / detach a workspace’s profile' },
];

export function registerBrowserProfilesIpc(deps: {
  ipc: { handle(channel: string, fn: (...args: any[]) => unknown): void };
  service: BrowserProfilesService;
  log: { error(msg: string, err?: unknown): void };
}): void {
  const { ipc, service, log } = deps;

  /** An unexpected failure becomes a refusal the UI can show — never a rejected invoke. */
  const run = async (channel: string, fn: () => Promise<BrowserProfileResult>): Promise<BrowserProfileResult> => {
    try {
      return await fn();
    } catch (e) {
      log.error(`browser-profiles: ${channel} failed`, e);
      return { ok: false, reason: 'failed', message: e instanceof Error ? e.message : String(e), profiles: service.list() };
    }
  };

  ipc.handle('browserProfiles:list', () => service.list());
  ipc.handle('browserProfiles:create', (name: unknown) => run('browserProfiles:create', () => service.create(name)));
  ipc.handle('browserProfiles:rename', (id: unknown, name: unknown) => run('browserProfiles:rename', () => service.rename(id, name)));
  ipc.handle('browserProfiles:delete', (id: unknown) => run('browserProfiles:delete', () => service.remove(id)));
  ipc.handle('browser:profileAttach', (wsId: unknown, profileId: unknown) => run('browser:profileAttach', () => service.assign(wsId, profileId)));
}
