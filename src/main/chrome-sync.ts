// Synchro Chrome (#1161, ADR 0019): ONE pass copies the sign-ins of the human's Chrome into the profil principal's partition.
// Every pass — first start, a store change, a catch-up, a request — is `runChromeSyncPass`, and every cookie goes through
// `decideCookieSync`. Nothing is ever written to Chrome and no cookie is ever removed from the panel.
//
// Electron-free (the panel is the injected `PanelCookieJar`; chrome-sync-host.ts builds it), so chrome-sync.test.ts drives the real
// pass, the real store reader and the real ledger. Only names, domains and times are ever written or logged — never a value.
import fs from 'node:fs';
import path from 'node:path';
import {
  cdpCookieFor,
  chromeCookieKey,
  cookieMetaFromRow,
  decideCookieSync,
  expiryOverHeld,
  FAILURE,
  keptCookie,
  panelCookieKey,
  panelDetailsFor,
  type ChromeCookie,
  type ChromeCookieMeta,
  type ChromeCookieRow,
  type ChromeSyncStatus,
  type HeldCookie,
  type PanelCookieDetails,
  type PanelSessionCookie,
} from '../shared/chrome-sync.ts';
import { isSiteExcluded, type ChromeSyncSettings } from '../shared/chrome-sync-settings.ts';
import { BUILTIN_SECRET, ChromeStoreError, decryptValue, deriveKey, encryptionOf, findCookieStore, readCookieRows, sweepCopies } from './chrome-store.ts';
import type { ChromiumSecret } from './chrome-keyring.ts';

/** The slice of a panel cookie the ledger reads from a `changed` event. */
export interface ChangedCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
}

/** The profil principal's cookie jar. */
export interface PanelCookieJar {
  /** The partition's directory on disk: the private copies and the ledger live in it, nowhere else. */
  dir: string;
  set(details: PanelCookieDetails): Promise<void>;
  /** `Network.setCookie` params; resolves with the indexes the panel refused. */
  setByCdp(cookies: Array<Record<string, unknown>>): Promise<number[]>;
  /** The cookies it holds that have an expiry, partition keys included. */
  persistent(): Promise<HeldCookie[]>;
  /** Its session cookies, partition keys included. */
  sessions(): Promise<PanelSessionCookie[]>;
  flush(): Promise<void>;
  /** Every change of the jar, ours included. */
  watch(listener: (cookie: ChangedCookie, cause: string, removed: boolean) => void): () => void;
}

export interface ChromeSyncDeps {
  /** Chromium's default profile directory. */
  chromeDir(): string;
  /** The profil principal's jar; null while the profile records are not known yet. */
  target(): PanelCookieJar | null;
  secret(): Promise<ChromiumSecret>;
  /** A reason this instance never reads Chrome, or null. */
  disabled?(): string | null;
  /** The human's settings (#1162), re-read before each write: off = Chrome is not read; a site exclu is not copied. */
  settings(): ChromeSyncSettings;
  now(): number;
  log: { info(m: string): void; warn(m: string): void };
}

export interface ChromeSync {
  run(): Promise<ChromeSyncStatus>;
  status(): ChromeSyncStatus;
  /** Start dating the panel's own changes; idempotent, a no-op while there is no target. */
  watchPanel(): void;
  /** True for a session cookie the synchro just wrote: it keeps its attributes, the profile's keep-alive must not give it an expiry. */
  wroteSessionCookie(dir: string, cookie: ChangedCookie): boolean;
  /** Write the ledger now (app quit). */
  flush(): void;
  stop(): void;
}

export const LEDGER_FILE = 'orchestra-chrome-sync.json';
const LEDGER_SAVE_MS = 250;
/** A pass the human turned off: the status keeps what the last real pass said. */
const OFF = Symbol('chrome-sync off');
/** How long our own write may take to come back as a `changed` event. */
const ECHO_MS = 30_000;

interface Ledger {
  version: 1;
  /** Set once the panel's own store was read for the change times it already had. */
  seeded: boolean;
  /** panel cookie key → when the panel last set or removed it. */
  panel: Record<string, number>;
  /** Chrome cookie key → Chrome's change time of the persistent cookie already copied. */
  copied: Record<string, number>;
  /** End of the last successful pass: Settings shows it after a restart too, the synchro off or failing (#1162). */
  lastSuccessAt?: number;
}

interface Attached {
  jar: PanelCookieJar;
  ledger: Ledger;
  unwatch: () => void;
  timer: ReturnType<typeof setTimeout> | null;
  /** Our writes not yet echoed; a list, since partitioned cookies share the panel key (the event carries no partition). */
  pending: Map<string, Array<{ value: string; until: number }>>;
  /** Session cookies are only remembered for this run: the panel drops them at quit, so the next start copies them again. */
  sessionCopied: Map<string, number>;
  syncedSession: Map<string, Set<string>>;
}

export function createChromeSync(deps: ChromeSyncDeps): ChromeSync {
  let attached: Attached | null = null;
  let lastSuccessAt: number | null = null;
  let lastFailure: string | null = null;
  let inFlight: Promise<ChromeSyncStatus> | null = null;
  let queued: Promise<ChromeSyncStatus> | null = null;
  let stopped = false;

  const status = (): ChromeSyncStatus => ({ lastSuccessAt, lastFailure });

  const ledgerFile = (a: Attached): string => path.join(a.jar.dir, LEDGER_FILE);
  const save = (a: Attached): void => {
    if (a.timer) clearTimeout(a.timer);
    a.timer = null;
    try {
      fs.mkdirSync(a.jar.dir, { recursive: true });
      const tmp = `${ledgerFile(a)}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(a.ledger), { mode: 0o600 });
      fs.renameSync(tmp, ledgerFile(a));
    } catch (e) {
      deps.log.warn(`chrome-sync: could not write the change ledger (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
    }
  };
  const saveSoon = (a: Attached): void => {
    a.timer ??= setTimeout(() => save(a), LEDGER_SAVE_MS);
  };
  const load = (dir: string): Ledger => {
    try {
      const l = JSON.parse(fs.readFileSync(path.join(dir, LEDGER_FILE), 'utf8')) as Partial<Ledger>;
      if (l && l.version === 1 && l.panel && l.copied) return { version: 1, seeded: l.seeded === true, panel: l.panel, copied: l.copied, lastSuccessAt: typeof l.lastSuccessAt === 'number' ? l.lastSuccessAt : undefined };
    } catch {
      /* first run, or unreadable: start again */
    }
    return { version: 1, seeded: false, panel: {}, copied: {} };
  };

  /** Cookies the panel held before anything dated them (the adopted profile's own sign-ins): its store's change times are the record. */
  const seed = (a: Attached): void => {
    if (a.ledger.seeded) return;
    const own = findCookieStore(a.jar.dir);
    if (own) {
      try {
        for (const row of readCookieRows(own, a.jar.dir)) {
          const c = cookieMetaFromRow(row);
          const key = panelCookieKey(c.hostKey, c.path, c.name);
          a.ledger.panel[key] = Math.max(a.ledger.panel[key] ?? 0, c.updatedAtMs);
        }
      } catch (e) {
        deps.log.warn(`chrome-sync: the panel's own store could not be dated (${(e as Error).name}); trying again next start`);
        return;
      }
    }
    a.ledger.seeded = true;
    save(a);
  };

  const unexpect = (a: Attached, key: string, value: string): boolean => {
    const list = a.pending.get(key) ?? [];
    const i = list.findIndex((e) => e.value === value);
    if (i < 0) return false;
    list.splice(i, 1);
    if (list.length === 0) a.pending.delete(key);
    return true;
  };

  const onChanged = (a: Attached) => (cookie: ChangedCookie, cause: string, removed: boolean): void => {
    const key = panelCookieKey(cookie.domain, cookie.path, cookie.name);
    const ours = a.pending.get(key)?.filter((e) => e.until > deps.now()) ?? [];
    if (ours.length > 0) a.pending.set(key, ours);
    else a.pending.delete(key);
    if (ours.length > 0 && removed && cause === 'overwrite') return;
    if (!removed && unexpect(a, key, cookie.value)) return;
    // time and eviction are not a change of the panel's side; a sign-out (`explicit`, `expired-overwrite`) is
    if (removed && (cause === 'expired' || cause === 'evicted')) return;
    a.syncedSession.delete(key); // the panel owns it now: the profile's keep-alive applies to it again
    a.ledger.panel[key] = deps.now();
    saveSoon(a);
  };

  const attach = (): Attached | null => {
    if (deps.disabled?.()) return null;
    const jar = deps.target();
    if (!jar) return attached;
    if (attached && attached.jar.dir === jar.dir) return attached;
    detach();
    const a: Attached = { jar, ledger: load(jar.dir), unwatch: () => {}, timer: null, pending: new Map(), sessionCopied: new Map(), syncedSession: new Map() };
    sweepCopies(jar.dir);
    lastSuccessAt ??= a.ledger.lastSuccessAt ?? null;
    seed(a);
    a.unwatch = jar.watch(onChanged(a));
    attached = a;
    return a;
  };

  const detach = (): void => {
    if (!attached) return;
    attached.unwatch();
    if (attached.timer) save(attached);
    attached = null;
  };

  /** Our own write: its `changed` event is not the panel's. */
  const expectEcho = (a: Attached, c: ChromeCookie): string => {
    const pkey = panelCookieKey(c.hostKey, c.path, c.name);
    a.pending.set(pkey, [...(a.pending.get(pkey) ?? []), { value: c.value, until: deps.now() + ECHO_MS }]);
    if (c.expiresAtMs === null) a.syncedSession.set(pkey, (a.syncedSession.get(pkey) ?? new Set()).add(c.value));
    return pkey;
  };

  /** A session cookie we copied and will not copy again (off, or its site exclu) is the panel's from now on: it gets the profile's
   *  keep-alive, or the next restart signs the panel out. */
  const handOver = async (a: Attached, settings: ChromeSyncSettings): Promise<void> => {
    const ours = (domain: string): boolean => !settings.enabled || isSiteExcluded(domain, settings.excludedSites);
    const keys = [...a.syncedSession.keys()].filter((k) => ours((JSON.parse(k) as string[])[0]));
    if (keys.length === 0) return;
    const kept = (await a.jar.sessions())
      .filter((c) => keys.includes(panelCookieKey(c.domain, c.path, c.name)) && a.syncedSession.get(panelCookieKey(c.domain, c.path, c.name))?.has(c.value))
      .map((c) => keptCookie(c, deps.now()));
    const pkeys = kept.map((c) => expectEcho(a, c));
    const refused = new Set(kept.length > 0 ? await a.jar.setByCdp(kept.map(cdpCookieFor)) : []);
    refused.forEach((i) => unexpect(a, pkeys[i], kept[i].value));
    for (const k of keys) if (![...refused].some((i) => pkeys[i] === k)) a.syncedSession.delete(k); // a refused one is tried again
    await a.jar.flush();
  };

  /** null = success. */
  const pass = async (): Promise<string | null | typeof OFF> => {
    const off = deps.disabled?.();
    if (off) return off;
    const a = attach(); // even when off: the panel's own changes stay dated
    const settings = deps.settings();
    if (a) await handOver(a, settings);
    const { enabled, excludedSites } = settings;
    if (!enabled) return OFF;
    if (!a) return FAILURE.noProfile;
    const store = findCookieStore(deps.chromeDir());
    if (!store) return FAILURE.noStore;
    let rows: ChromeCookieRow[];
    try {
      rows = readCookieRows(store, a.jar.dir);
    } catch (e) {
      if (e instanceof ChromeStoreError) {
        deps.log.warn(`chrome-sync: ${e.kind} store (${e.message})`);
        return e.kind === 'format' ? FAILURE.format : FAILURE.unreadable;
      }
      throw e;
    }

    const started = deps.now();
    const copiedAt = (c: ChromeCookieMeta, key: string): number | null => (c.expiresAtMs === null ? a.sessionCopied.get(key) : a.ledger.copied[key]) ?? null;
    const decide = (c: ChromeCookieMeta, key: string, excluded: readonly string[]): boolean =>
      !isSiteExcluded(c.hostKey, excluded) &&
      decideCookieSync({ chrome: c, panelChangedAtMs: a.ledger.panel[panelCookieKey(c.hostKey, c.path, c.name)] ?? null, copiedUpdatedAtMs: copiedAt(c, key), nowMs: deps.now() }).copy;
    const wanted = rows.map((row) => ({ row, meta: cookieMetaFromRow(row) })).filter(({ meta }) => decide(meta, chromeCookieKey(meta), excludedSites));

    // the keyring is asked only when a cookie worth copying is sealed with it
    let keyringFailure: string | null = null;
    let v11: Buffer | null = null;
    if (wanted.some(({ row }) => encryptionOf(row) === 'v11')) {
      const s = await deps.secret();
      if (s.ok) v11 = deriveKey(s.secret);
      else keyringFailure = { locked: FAILURE.keyringLocked, 'no-key': FAILURE.keyringNoKey, unavailable: FAILURE.keyringUnavailable, 'no-tool': FAILURE.keyringNoTool }[s.reason];
    }
    const v10 = deriveKey(BUILTIN_SECRET);

    let copied = 0;
    let refused = 0;
    let unknown = 0;
    let badV10 = 0;
    let badV11 = 0;
    // written through CDP: partitioned cookies (the cookie API has no partition key), and what the API refuses
    const byCdp: Array<{ cookie: ChromeCookie; meta: ChromeCookieMeta; key: string }> = [];
    // what the panel already keeps across restarts, asked only when Chrome brings a session cookie
    const held = new Map(
      wanted.some(({ meta }) => meta.expiresAtMs === null)
        ? (await a.jar.persistent()).map((h) => [chromeCookieKey({ ...h, hostKey: h.domain, partitionKey: h.partitionKey ?? null }), h.expires])
        : [],
    );
    const noteCopied = (c: ChromeCookieMeta, key: string): void => {
      copied++;
      if (c.expiresAtMs === null) a.sessionCopied.set(key, c.updatedAtMs);
      else a.ledger.copied[key] = c.updatedAtMs;
    };

    for (const { row, meta } of wanted) {
      const kind = encryptionOf(row);
      let value: string | null = String(row.value ?? '');
      if (kind === 'unknown') {
        unknown++;
        continue;
      }
      if (kind !== null) {
        const key = kind === 'v10' ? v10 : v11;
        if (!key) continue;
        value = decryptValue(row.encrypted_value as Buffer, meta.hostKey, key);
        if (value === null) {
          if (kind === 'v10') badV10++;
          else badV11++;
          continue;
        }
      }
      const key = chromeCookieKey(meta);
      const over = meta.expiresAtMs === null ? held.get(key) : undefined;
      const cookie: ChromeCookie = { ...meta, value, ...(over !== undefined ? { expiresAtMs: expiryOverHeld(over, deps.now()) } : {}) };
      // decided again at write time: the panel or the human may have changed it while the earlier writes were in flight
      const now = deps.settings();
      if (!now.enabled) break;
      if (!decide(meta, key, now.excludedSites)) continue;
      if (meta.partitionKey) {
        byCdp.push({ cookie, meta, key });
        continue;
      }
      const pkey = expectEcho(a, cookie);
      try {
        await a.jar.set(panelDetailsFor(cookie));
        noteCopied(meta, key);
      } catch {
        // e.g. Electron's `cookies.set` cannot overwrite an HttpOnly cookie with one that is not
        unexpect(a, pkey, cookie.value);
        byCdp.push({ cookie, meta, key });
      }
    }

    const last = deps.settings();
    const batch = last.enabled ? byCdp.filter(({ cookie }) => !isSiteExcluded(cookie.hostKey, last.excludedSites)) : [];
    if (batch.length > 0) {
      const pkeys = batch.map(({ cookie }) => expectEcho(a, cookie));
      const no = new Set(await a.jar.setByCdp(batch.map(({ cookie }) => cdpCookieFor(cookie))));
      batch.forEach(({ cookie, meta, key }, i) => {
        if (no.has(i)) {
          unexpect(a, pkeys[i], cookie.value);
          refused++;
        } else noteCopied(meta, key);
      });
    }

    if (copied > 0) {
      await a.jar.flush();
      save(a);
    }
    if (copied > 0 || refused > 0 || unknown + badV10 + badV11 > 0) {
      deps.log.info(`chrome-sync: copied ${copied}, refused ${refused}, unreadable ${unknown + badV10 + badV11} of ${rows.length} in ${deps.now() - started} ms`);
    }
    if (!deps.settings().enabled) return OFF;
    if (keyringFailure) return keyringFailure;
    // a key that opens any cookie of the store is the right one: the others are dead rows, not a failure
    const opensNone = (kind: 'v10' | 'v11', key: Buffer): boolean =>
      !rows.some((row) => encryptionOf(row) === kind && decryptValue(row.encrypted_value as Buffer, String(row.host_key), key) !== null);
    if ((badV11 > 0 && opensNone('v11', v11!)) || (badV10 > 0 && opensNone('v10', v10))) return FAILURE.badKey;
    if (unknown > 0) return FAILURE.format;
    // some cookies the panel will never take; a failure only while it has taken none
    if (refused > 0 && copied === 0 && a.sessionCopied.size === 0 && Object.keys(a.ledger.copied).length === 0) return FAILURE.rejected;
    return null;
  };

  const start = (): Promise<ChromeSyncStatus> => {
    inFlight = (async () => {
      let failure: string | null | typeof OFF;
      try {
        failure = await pass();
      } catch (e) {
        deps.log.warn(`chrome-sync: pass failed (${(e as { code?: string }).code ?? (e as Error).name})`);
        failure = FAILURE.internal;
      }
      if (failure === OFF) return status();
      if (failure === null) {
        lastSuccessAt = deps.now();
        if (attached) {
          attached.ledger.lastSuccessAt = lastSuccessAt;
          saveSoon(attached);
        }
      } else if (failure !== lastFailure) deps.log.warn(`chrome-sync: ${failure}`);
      lastFailure = failure;
      return status();
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };

  return {
    status,
    // one pass at a time; a request during a pass gets the NEXT one, which starts after it (the store may have changed since)
    run: () => {
      if (stopped) return Promise.resolve(status());
      if (queued) return queued;
      if (!inFlight) return start();
      queued = inFlight.then(() => {
        queued = null;
        return stopped ? status() : start();
      });
      return queued;
    },
    watchPanel: () => void attach(),
    wroteSessionCookie: (dir, cookie) =>
      attached?.jar.dir === dir && (attached.syncedSession.get(panelCookieKey(cookie.domain, cookie.path, cookie.name))?.has(cookie.value) ?? false),
    flush: () => {
      if (attached?.timer) save(attached);
    },
    stop: () => {
      stopped = true;
      detach();
    },
  };
}

// ── the app's one instance ───────────────────────────────────────────────────

let current: ChromeSync | null = null;

export function installChromeSync(sync: ChromeSync | null): void {
  current = sync;
}

/** One pass of the synchro Chrome — the ONE entry used at first start, on a store change, for the catch-up and on request. */
export function runChromeSyncPass(): Promise<ChromeSyncStatus> {
  return current ? current.run() : Promise.resolve({ lastSuccessAt: null, lastFailure: null });
}

/** When the last pass succeeded and, if the last one failed, why. */
export function chromeSyncStatus(): ChromeSyncStatus {
  return current ? current.status() : { lastSuccessAt: null, lastFailure: null };
}
