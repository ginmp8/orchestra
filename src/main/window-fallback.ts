// #1187 — the window verbs the daemon serves with NO app attached, because it holds what they act on: the profile records (store.json) and the synchro
// Chrome's settings file. The SAME services as the app's, over the daemon's records. A profile DELETE is not here: the stored sign-ins to erase are the app's.
import { serveWindowCall, windowActions } from './window-actions.ts';
import { createBrowserProfilesService, type BrowserProfilesDeps } from './browser-profiles.ts';
import { createChromeSyncSettingsService, createChromeSyncSettingsStore } from './chrome-sync-settings.ts';
import type { BrowserPanelState, BrowserProfile, BrowserProfileId } from '../shared/types';
import type { WindowCallReply } from '../shared/window-verbs.ts';

export interface WindowFallbackDeps {
  getProfiles(): BrowserProfile[];
  setProfiles(next: BrowserProfile[]): Promise<void>;
  workspaces(): ReadonlyArray<{ id: string; browserProfileId?: BrowserProfileId }>;
  setWorkspaceProfile(wsId: string, profileId: BrowserProfileId | undefined): Promise<void>;
  /** chrome-sync.json, the file the app reads at every pass. */
  chromeSyncFile(): string;
  mintId(): BrowserProfileId;
  now(): number;
  warn(msg: string, err?: unknown): void;
}

const ALONE = new Set([
  'browserProfiles', 'browserProfileCreate', 'browserProfileRename', 'browserProfileAttach',
  'chromeSyncState', 'chromeSyncSetEnabled', 'chromeSyncExclude', 'chromeSyncInclude',
]);

export function createWindowFallback(d: WindowFallbackDeps): (method: string, args: readonly unknown[]) => Promise<WindowCallReply> | null {
  // No app, no panel: nothing to rebuild, no in-memory session to clear.
  const noPanel: Pick<BrowserProfilesDeps, 'reprofilePanel' | 'clearEphemeral' | 'openPanelsOn' | 'settleViews' | 'stopSignIns' | 'clearStorage'> = {
    reprofilePanel: (wsId) => ({ wsId, tabs: [] }) as unknown as BrowserPanelState,
    clearEphemeral: async () => {},
    openPanelsOn: () => [],
    settleViews: async () => true,
    stopSignIns: () => {},
    clearStorage: async () => {
      throw new Error('open Orchestra to erase a profile’s stored sign-ins');
    },
  };
  const profiles = createBrowserProfilesService({ ...d, ...noPanel });
  const chromeSync = createChromeSyncSettingsService({
    store: createChromeSyncSettingsStore(d.chromeSyncFile),
    runPass: () => {}, // the app runs one when it starts
    status: () => ({ lastSuccessAt: null, lastFailure: null }),
    warn: d.warn,
  });
  const actions = windowActions({ profiles, chromeSync });
  return (method, args) => (ALONE.has(method) ? serveWindowCall(actions, { method, args }) : null);
}
