// #462 — the profils navigateur (#400) of an app that is only a client: the panels / partitions stay in the app, the records (store.json) stay in the daemon.
// Daemon side: three attach-server methods (no OrchestraAPI member — the human-only IPC stays app-local). App side: a sync mirror the service + the panel resolver read.
import type { BrowserProfile, BrowserProfileId } from '../shared/types';

export const PROFILES_READ = 'hostd.profiles.read';
export const PROFILES_WRITE = 'hostd.profiles.write';
export const PROFILES_SET_WS = 'hostd.profiles.setWorkspace';

export interface ProfilesSnapshot { profiles: BrowserProfile[]; workspaces: Array<{ id: string; browserProfileId?: BrowserProfileId }> }

/** Daemon: the records the app's service needs, and the two writes it makes. */
export function profilesHostMethods(deps: {
  read(): ProfilesSnapshot;
  write(next: BrowserProfile[]): Promise<void>;
  setWorkspace(wsId: string, profileId: BrowserProfileId | undefined): Promise<void>;
}): [string, (event: unknown, ...args: any[]) => unknown][] {
  return [
    [PROFILES_READ, () => deps.read()],
    [PROFILES_WRITE, (_e, next) => (Array.isArray(next) ? deps.write(next as BrowserProfile[]) : Promise.reject(new Error('profiles: a list is required')))],
    [PROFILES_SET_WS, (_e, wsId, profileId) => (typeof wsId === 'string' ? deps.setWorkspace(wsId, typeof profileId === 'string' ? profileId : undefined) : Promise.reject(new Error('profiles: a workspace id is required')))],
  ];
}

/** App: what the daemon recorded, kept in step by the read on attach, the pushes and the service's own writes. */
export function createProfilesMirror(call: (method: string, args: unknown[]) => Promise<unknown>) {
  let profiles: BrowserProfile[] = [];
  const wsProfile = new Map<string, BrowserProfileId | undefined>();
  const apply = (s: ProfilesSnapshot): void => {
    profiles = s.profiles;
    wsProfile.clear();
    for (const w of s.workspaces) wsProfile.set(w.id, w.browserProfileId);
  };
  return {
    refresh: async (): Promise<void> => apply((await call(PROFILES_READ, [])) as ProfilesSnapshot),
    getProfiles: (): BrowserProfile[] => profiles,
    profileOf: (wsId: string): BrowserProfileId | undefined => wsProfile.get(wsId),
    workspaces: (): Array<{ id: string; browserProfileId?: BrowserProfileId }> => [...wsProfile].map(([id, browserProfileId]) => ({ id, browserProfileId })),
    setProfiles: async (next: BrowserProfile[]): Promise<void> => {
      await call(PROFILES_WRITE, [next]);
      profiles = next;
    },
    setWorkspaceProfile: async (wsId: string, profileId: BrowserProfileId | undefined): Promise<void> => {
      await call(PROFILES_SET_WS, [wsId, profileId ?? null]);
      wsProfile.set(wsId, profileId);
    },
    /** A daemon push: a workspace record changed / went. */
    onPush: (channel: string, args: unknown[]): void => {
      if (channel === 'workspace:update') {
        const w = args[0] as { id?: string; browserProfileId?: BrowserProfileId } | undefined;
        if (w?.id) wsProfile.set(w.id, w.browserProfileId);
      } else if (channel === 'workspace:removed') wsProfile.delete(args[0] as string);
      else if (channel === 'workspaces:removed') for (const id of args[0] as string[]) wsProfile.delete(id);
    },
  };
}
export type ProfilesMirror = ReturnType<typeof createProfilesMirror>;
