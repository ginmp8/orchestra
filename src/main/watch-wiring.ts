// Production wiring of `POST /watch` (#898): the session-key vouch (ADR 0008) and the target resolution (id | id prefix | branch | name) over the live store.
import { resolveHandle } from '../cli/resolve-handle.ts';
import { sessionKeys } from './session-identity-host.ts';
import { store } from './store.ts';
import type { WatchHostDeps } from './watch-host.ts';

export const watchHostDeps: WatchHostDeps = {
  vouches: (id, key) => sessionKeys().verify(id, key ?? '') === 'ok',
  resolveWs: (ref) => {
    const live = store.workspaces.filter((w) => !w.archived);
    const byBranch = live.filter((w) => w.branch === ref);
    const id =
      byBranch.length === 1
        ? byBranch[0].id
        : (() => {
            const r = resolveHandle(ref, live.map((w) => ({ id: w.id, name: w.name })), 'watch');
            return r.ok ? r.id : null;
          })();
    if (!id) return null;
    return { id, status: store.getWorkspace(id)?.status ?? null };
  },
};
