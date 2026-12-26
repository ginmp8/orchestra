// #1187 — the Electron wiring of the window verbs, in the APP: the daemon's `window.call` is answered with the same services and functions the window's
// own IPC channels call (main/window-actions.ts). Called once from index.ts, when the app is attached.
import fs from 'node:fs';
import path from 'node:path';
import * as browserPanel from './browser-panel';
import { HUMAN_OPENER } from '../shared/browser-tab-policy.ts';
import { listAgentBrowsing } from './browser-agent-activity';
import { apiHandlers } from './api-handlers';
import { addHostRequestHandlers } from './hostd-reverse-wiring';
import { platform } from './platform';
import { WINDOW_CALL_METHOD } from '../shared/window-verbs.ts';
import { serveWindowCall, windowActions, type LoginActions } from './window-actions.ts';
import type { BrowserProfilesService } from './browser-profiles.ts';
import type { ChromeSyncSettingsService } from './chrome-sync-settings.ts';
import type { BlocNavigationGate } from './bloc-html-guard.ts';
import type { WindowCommands } from './window-commands.ts';

export function initWindowActions(d: {
  profiles: BrowserProfilesService;
  chromeSync: ChromeSyncSettingsService;
  bloc: BlocNavigationGate;
  commands: WindowCommands;
  login: LoginActions;
  accounts(): Promise<ReadonlyArray<{ id: string; label?: string }>>;
}): void {
  const actions = windowActions({
    profiles: d.profiles,
    chromeSync: d.chromeSync,
    bloc: d.bloc,
    command: (c) => d.commands.ask(c),
    login: d.login,
    accountId: async (ref) => {
      const all = await d.accounts();
      return (all.find((a) => a.id === ref) ?? all.find((a) => a.label === ref))?.id ?? ref;
    },
    agentBrowsing: listAgentBrowsing,
    openExternal: (url) => apiHandlers.openExternal(url),
    revealLogs: () => apiHandlers.revealLogs(),
    panel: {
      state: (wsId) => browserPanel.getState(wsId),
      navigate: (wsId, url) => browserPanel.navigate(wsId, url, undefined, { keyboard: false }),
      back: (wsId) => browserPanel.goBack(wsId, undefined, { keyboard: false }),
      forward: (wsId) => browserPanel.goForward(wsId, undefined, { keyboard: false }),
      reload: (wsId) => browserPanel.reload(wsId, undefined, { keyboard: false }),
      tabNew: (wsId, url) => browserPanel.tryOpenTab(wsId, { url, openedBy: HUMAN_OPENER, activate: true }),
      tabActivate: (wsId, tabId) => browserPanel.tryActivateTab(wsId, tabId),
      tabClose: (wsId, tabId) => browserPanel.tryCloseTab(wsId, tabId, HUMAN_OPENER),
    },
    design: {
      arm: (wsId) => browserPanel.designModeArm(wsId),
      disarm: (wsId) => browserPanel.designModeDisarm(wsId),
      armed: browserPanel.isDesignArmed,
      poll: (wsId) => browserPanel.designModePoll(wsId),
      lastPick: browserPanel.lastDesignPick,
      saveShot: (wsId, png) => {
        const dir = path.join(platform.getUserDataDir(), 'orchestra', 'design-picks');
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const file = path.join(dir, `${wsId}.png`);
        fs.writeFileSync(file, Buffer.from(png, 'base64'), { mode: 0o600 });
        return file;
      },
    },
  });
  addHostRequestHandlers({ [WINDOW_CALL_METHOD]: (payload) => serveWindowCall(actions, payload) });
}
