// Synchro Chrome (#1161): the app's wiring — the profil principal's session as the jar, the Chrome directory watch, the retry. The pass is
// chrome-sync.ts. The app owns the partitions (the daemon has no panel), so only the app runs it, and it is never awaited by the boot.
import { session, WebContentsView } from 'electron';
import os from 'node:os';
import path from 'node:path';
import type { BrowserProfileId } from '../shared/types';
import { profilePartition } from '../shared/browser-profile.ts';
import { FAILURE, type HeldCookie, type PanelSessionCookie } from '../shared/chrome-sync.ts';
import { isIsolatedInstance } from '../shared/password-store.ts';
import { createChromeSync, installChromeSync, runChromeSyncPass, type ChromeSync, type PanelCookieJar } from './chrome-sync.ts';
import { chromeProfileDir, findCookieStore } from './chrome-store.ts';
import { readChromiumSecret } from './chrome-keyring.ts';
import { chromeSyncSettingsStore } from './chrome-sync-settings-host';
import { seatSendAll } from './browser-cdp-seat.ts';
import { setSyncCookieProbe } from './browser-panel';
import { createWatcher } from './watchers';
import { log } from './logger';
import type { ResilientWatcher } from '../shared/resilient-watch.ts';

/** Chrome commits its store every ~30 s; one pass per burst of writes. */
const DEBOUNCE_MS = 1000;
const MAX_WAIT_MS = 5000;
/** While a pass fails (locked keyring, no store yet…) nothing on disk may say when it stops failing. */
const RETRY_MS = 30_000;

function principalJar(id: BrowserProfileId): PanelCookieJar {
  const ses = session.fromPartition(profilePartition(id));
  const dir = ses.storagePath;
  if (!dir) throw new Error('chrome-sync: the profil principal has no storage directory');
  // partition keys exist only on the CDP: a throwaway view on the profile's session
  const cdp = async (method: string, params: ReadonlyArray<Record<string, unknown>>): Promise<unknown[]> => {
    const view = new WebContentsView({ webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    try {
      await view.webContents.loadURL('about:blank');
      return await seatSendAll(view.webContents, method, params);
    } finally {
      view.webContents.close();
    }
  };
  return {
    dir,
    set: (d) => ses.cookies.set(d),
    setByCdp: async (cookies) => {
      const answers = await cdp('Network.setCookie', cookies);
      return answers.flatMap((a, i) => ((a as { success?: boolean } | null)?.success ? [] : [i]));
    },
    persistent: async () => {
      const [answer] = await cdp('Network.getAllCookies', [{}]);
      if (!answer) throw new Error('chrome-sync: the panel cookies could not be read');
      return (answer as { cookies: Array<HeldCookie & { session: boolean }> }).cookies.filter((c) => !c.session);
    },
    sessions: async () => {
      const [answer] = await cdp('Network.getAllCookies', [{}]);
      if (!answer) throw new Error('chrome-sync: the panel cookies could not be read');
      return (answer as { cookies: Array<PanelSessionCookie & { session: boolean }> }).cookies.filter((c) => c.session);
    },
    flush: () => ses.cookies.flushStore(),
    watch: (listener) => {
      const f = (_e: unknown, cookie: Electron.Cookie, cause: string, removed: boolean): void => listener(cookie, cause, removed);
      ses.cookies.on('changed', f);
      return () => void ses.cookies.removeListener('changed', f);
    },
  };
}

let started: { sync: ChromeSync; stop(): void } | null = null;

/** Start the synchro Chrome (idempotent): date the panel's changes at once, run the first pass, follow Chrome's store.
 *  `principal` = the profil principal's id, asked at every pass (undefined while the profile records are not known). */
export function startChromeSync(opts: { principal: () => BrowserProfileId | undefined }): void {
  if (started || process.platform !== 'linux') return;
  const profileDir = chromeProfileDir(process.env, os.homedir());
  // a dev / test instance never reads the human's Chrome or keyring unless it brings its own (ORCHESTRA_KEYRING=probe)
  const disabled = (): string | null => (isIsolatedInstance(process.env) ? FAILURE.isolated : null);
  let jar: { id: BrowserProfileId; jar: PanelCookieJar } | null = null;
  const sync = createChromeSync({
    chromeDir: () => profileDir,
    target: () => {
      const id = opts.principal();
      if (!id) return null;
      if (jar?.id !== id) jar = { id, jar: principalJar(id) };
      return jar.jar;
    },
    secret: () => readChromiumSecret(),
    disabled,
    settings: () => chromeSyncSettingsStore.read(), // #1162: on / off + the sites exclus
    now: () => Date.now(),
    log,
  });
  installChromeSync(sync);
  setSyncCookieProbe((ses, cookie) => !!ses.storagePath && sync.wroteSessionCookie(ses.storagePath, cookie));
  if (disabled()) {
    started = { sync, stop: () => {} };
    return;
  }

  let watcher: ResilientWatcher | null = null;
  let debounce: ReturnType<typeof setTimeout> | null = null;
  let firstChangeAt = 0;
  const changed = (): void => {
    if (debounce) clearTimeout(debounce);
    else firstChangeAt = Date.now();
    debounce = setTimeout(
      () => {
        debounce = null;
        void runChromeSyncPass();
      },
      Math.max(0, Math.min(DEBOUNCE_MS, firstChangeAt + MAX_WAIT_MS - Date.now())),
    );
  };
  // armed only once Chrome's directory exists: no Chromium must not read as a degraded watch. The watch never creates anything there.
  const arm = (): void => {
    if (watcher) return;
    const store = findCookieStore(profileDir);
    if (!store) return;
    watcher = createWatcher({
      name: 'chrome-sync',
      label: 'Synchro Chrome',
      dir: path.dirname(store),
      fallback: `${RETRY_MS / 1000} s retry`,
      fallbackFr: `nouvel essai toutes les ${RETRY_MS / 1000} s`,
      filter: (f) => f === null || f.startsWith('Cookies'),
      onChange: changed,
      onRecover: () => void runChromeSyncPass(),
    });
    watcher.start();
  };
  const tick = setInterval(() => {
    arm();
    if (sync.status().lastFailure !== null || !watcher) void runChromeSyncPass();
  }, RETRY_MS);
  tick.unref?.();

  try {
    sync.watchPanel();
  } catch (e) {
    log.warn('chrome-sync: could not attach to the profil principal', e);
  }
  arm();
  // after this turn of the loop: the first pass never sits in front of the window
  setImmediate(() => void runChromeSyncPass());

  started = {
    sync,
    stop: () => {
      clearInterval(tick);
      if (debounce) clearTimeout(debounce);
      watcher?.stop();
      sync.stop();
    },
  };
}

/** App quit: the change ledger reaches disk. */
export function stopChromeSync(): void {
  started?.stop();
  started = null;
  installChromeSync(null);
  setSyncCookieProbe(null);
}
