// #1161 rig: the app's wiring of the profil principal, in a windowless Electron — the same calls src/main/index.ts makes (platform, panel,
// profile mirror over a stub daemon, profile resolver, synchro Chrome), then a line-JSON control channel for the driver.
// Built by chrome-sync.rig.test.ts into dist-electron/chrome-sync-rig/. No window is ever shown (--ozone-platform=headless).
import { app, BrowserWindow, session, WebContentsView } from 'electron';
import fs from 'node:fs';
import readline from 'node:readline';
import { initPlatform } from '../../src/main/platform';
import { createElectronPlatform } from '../../src/main/platform/electron';
import { destroyPanel, ensurePanel, flushBrowserTabs, flushProfileStorage, initBrowserPanels, navigate, tabContents } from '../../src/main/browser-panel';
import { bindProfilesMirror, initBrowserProfiles } from '../../src/main/browser-profiles-host';
import { createProfilesMirror, PROFILES_READ } from '../../src/main/hostd-profiles';
import { startChromeSync, stopChromeSync } from '../../src/main/chrome-sync-host';
import { chromeSyncStatus, runChromeSyncPass } from '../../src/main/chrome-sync';
import { effectiveProfileId, ephemeralPartition, profilePartition } from '../../src/shared/browser-profile';
import { initLogger } from '../../src/main/logger';

interface RigStore {
  profiles: Array<{ id: string; name: string; createdAt: number }>;
  workspaces: Array<{ id: string; browserProfileId?: string }>;
}

app.setPath('userData', process.env.RIG_USER_DATA as string);
const say = (m: unknown): void => void process.stdout.write(`RIG:${JSON.stringify(m)}\n`);
let win: BrowserWindow | null = null;
initPlatform(createElectronPlatform(() => win));

const store = JSON.parse(fs.readFileSync(process.env.RIG_STORE as string, 'utf8')) as RigStore;

const partitionOf = (ws: string): string => {
  const id = effectiveProfileId(store.workspaces.find((w) => w.id === ws)?.browserProfileId as never, store.profiles as never);
  return id ? profilePartition(id) : ephemeralPartition(ws);
};

/** Every cookie of a partition, partition keys included (Electron's `cookies.get` does not report them). */
async function cookiesOf(partition: string): Promise<unknown[]> {
  const view = new WebContentsView({ webPreferences: { session: session.fromPartition(partition), sandbox: true } });
  try {
    await view.webContents.loadURL('about:blank');
    view.webContents.debugger.attach('1.3');
    const r = (await view.webContents.debugger.sendCommand('Network.getAllCookies')) as { cookies: unknown[] };
    view.webContents.debugger.detach();
    return r.cookies;
  } finally {
    view.webContents.close();
  }
}

const ops: Record<string, (a: Record<string, string>) => unknown> = {
  /** Open `url` in the workspace's panel and answer the page's text. */
  open: async ({ ws, url }) => {
    ensurePanel(ws);
    await navigate(ws, url);
    const wc = tabContents(ws, ensurePanel(ws).activeId);
    if (!wc) throw new Error('no tab');
    for (let i = 0; i < 200 && wc.isLoading(); i++) await new Promise((r) => setTimeout(r, 25));
    return wc.executeJavaScript('document.body.innerText');
  },
  close: ({ ws }) => destroyPanel(ws),
  cookies: ({ ws }) => cookiesOf(partitionOf(ws)),
  status: () => chromeSyncStatus(),
  pass: () => runChromeSyncPass(),
  partitionDir: ({ ws }) => session.fromPartition(partitionOf(ws)).storagePath,
  quit: async () => {
    flushBrowserTabs();
    flushProfileStorage();
    stopChromeSync();
    for (const p of store.profiles) await session.fromPartition(profilePartition(p.id as never)).cookies.flushStore();
    setTimeout(() => app.quit(), 50);
    return true;
  },
};

app.on('window-all-closed', () => {});

void app.whenReady().then(async () => {
  initLogger();
  // offscreen: a windowless (headless ozone) Electron crashes creating a normal window; the panel views it hosts are the product's own
  win = new BrowserWindow({ width: 900, height: 600, show: false, webPreferences: { offscreen: true } });
  await win.loadURL('about:blank');
  initBrowserPanels(() => win);
  initBrowserProfiles(() => win?.webContents.id ?? null);
  // the daemon's answer to the app's mirror
  const profiles = createProfilesMirror(async (method) => (method === PROFILES_READ ? { profiles: store.profiles, workspaces: store.workspaces } : undefined));
  bindProfilesMirror(profiles);
  await profiles.refresh();
  const t0 = Date.now();
  // index.ts passes `effectiveProfileId(undefined, …)`; the `??` only holds until #1160 gives « no recorded choice » the profil principal
  startChromeSync({ principal: () => effectiveProfileId(undefined, profiles.getProfiles()) ?? profiles.getProfiles()[0]?.id });
  say({ ready: true, startMs: Date.now() - t0 });

  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const { seq, op, ...args } = JSON.parse(line) as { seq: number; op: string };
    Promise.resolve()
      .then(() => ops[op](args as unknown as Record<string, string>))
      .then(
        (result) => say({ seq, result }),
        (e: Error) => say({ seq, error: e.message }),
      );
  });
});
