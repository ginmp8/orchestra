// The human looked at a workspace — on the desktop or through the Accès mobile (#337, GLOSSARY.md « Non lu »): clears the unread bell and
// NOTHING else — reading ends no wait (#1136). ONE definition for both surfaces.

import { platform } from './platform';
import { store } from './store';
import type { Workspace } from '../shared/types';

export async function markWorkspaceSeen(id: string): Promise<void> {
  const ws = store.getWorkspace(id);
  if (!ws || ws.archived || !ws.autoUnread) return;
  // Explicit `undefined`, not a dropped key: `workspace:update` is merged
  // into the renderer store, so omitting it would leave the bell on screen.
  const updated: Workspace = { ...ws, autoUnread: undefined };
  await store.upsertWorkspace(updated);
  platform.broadcast('workspace:update', updated);
}
