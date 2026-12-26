// #1162 — the synchro Chrome's settings on disk and their operations. Electron-free. The file is the APP's own
// (the partitions live there, the daemon never syncs). Only the human changes them: main/chrome-sync-settings-ipc.ts.
import fs from 'node:fs';
import path from 'node:path';
import { checkNewSite, parseChromeSyncSettings, type ChromeSyncSettings } from '../shared/chrome-sync-settings.ts';
import type { ChromeSyncResult, ChromeSyncView } from '../shared/types';

const UNREADABLE =
  'The Chrome sync settings file could not be read, so the sync is off and the excluded sites it held are not shown. Turning the sync on writes a new file and keeps the old one beside it (chrome-sync.json.bad): add the excluded sites again.';

export interface ChromeSyncSettingsStore {
  read(): ChromeSyncSettings & { problem: string | null };
  write(next: ChromeSyncSettings): void;
}

/** Read at every use (a pass, a poll): an absent file is the default (on, nothing excluded); an unreadable or
 *  corrupt one reads as OFF, never as "nothing excluded". */
export function createChromeSyncSettingsStore(file: () => string): ChromeSyncSettingsStore {
  return {
    read() {
      let text: string;
      try {
        text = fs.readFileSync(file(), 'utf8');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { enabled: true, excludedSites: [], problem: null };
        return { enabled: false, excludedSites: [], problem: UNREADABLE };
      }
      const parsed = parseChromeSyncSettings(text);
      return parsed ? { ...parsed, problem: null } : { enabled: false, excludedSites: [], problem: UNREADABLE };
    },
    write({ enabled, excludedSites }) {
      const to = file();
      fs.mkdirSync(path.dirname(to), { recursive: true });
      // Never write over sites we could not read: a failing read throws (nothing changes), a corrupt file is kept aside.
      let old: string | null = null;
      try {
        old = fs.readFileSync(to, 'utf8');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
      if (old !== null && !parseChromeSyncSettings(old)) fs.renameSync(to, `${to}.bad`);
      fs.writeFileSync(`${to}.tmp`, JSON.stringify({ enabled, excludedSites }, null, 2), { mode: 0o600 });
      fs.renameSync(`${to}.tmp`, to);
    },
  };
}

export interface ChromeSyncSettingsDeps {
  store: ChromeSyncSettingsStore;
  /** #1161's `runChromeSyncPass`. */
  runPass(): unknown;
  /** #1161's `chromeSyncStatus`. */
  status(): { lastSuccessAt: number | null; lastFailure: string | null };
  warn(msg: string, err?: unknown): void;
}

export function createChromeSyncSettingsService(deps: ChromeSyncSettingsDeps) {
  const view = (): ChromeSyncView => {
    const { enabled, excludedSites, problem } = deps.store.read();
    const { lastSuccessAt, lastFailure } = deps.status();
    return { enabled, excludedSites, problem, lastSuccessAt, lastFailure };
  };
  const done = (): ChromeSyncResult => ({ ok: true, view: view() });
  /** Never awaited: a pass may wait on the keyring, the dialog does not. */
  const runPass = (): void => {
    const failed = (e: unknown) => deps.warn('chrome-sync: the pass asked from Settings failed', e);
    try {
      Promise.resolve(deps.runPass()).catch(failed);
    } catch (e) {
      failed(e);
    }
  };
  const settings = (): ChromeSyncSettings => {
    const { enabled, excludedSites } = deps.store.read();
    return { enabled, excludedSites };
  };

  return {
    view,
    setEnabled(on: unknown): ChromeSyncResult {
      if (typeof on !== 'boolean') return { ok: false, reason: 'invalid', message: 'On or off is required.', view: view() };
      const was = deps.store.read();
      deps.store.write({ enabled: on, excludedSites: was.excludedSites });
      if (on !== was.enabled) runPass(); // on: copy at once; off: the pass hands the copied session sign-ins to the panel
      return done();
    },
    exclude(raw: unknown): ChromeSyncResult {
      const now = settings();
      const check = checkNewSite(raw, now.excludedSites);
      if (!check.ok) return { ok: false, reason: check.reason, message: check.message, view: view() };
      deps.store.write({ ...now, excludedSites: [...now.excludedSites, check.site] });
      if (now.enabled) runPass(); // the pass hands that site's copied session sign-ins to the panel
      return done();
    },
    /** Takes a site off the list; the synchro resumes for it at once. */
    include(site: unknown): ChromeSyncResult {
      const now = settings();
      if (typeof site !== 'string' || !now.excludedSites.includes(site)) {
        return { ok: false, reason: 'unknown-site', message: 'That site is not in the list.', view: view() };
      }
      deps.store.write({ ...now, excludedSites: now.excludedSites.filter((s) => s !== site) });
      if (now.enabled) runPass();
      return done();
    },
  };
}
export type ChromeSyncSettingsService = ReturnType<typeof createChromeSyncSettingsService>;
