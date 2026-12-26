// Synchro Chrome (#1161): reading Chrome's cookie store. The source file is only ever COPIED (never opened by SQLite, never written);
// the copy lives in a private directory inside the caller's `scratchParent` and is removed before the function returns, throw or not.
// Electron-free. Explicit `.ts` imports: loaded by the type-stripping test runner.
import { createDecipheriv, createHash, pbkdf2Sync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { loadDatabaseCtor } from './bus-binding.ts';
import { MIN_STORE_VERSION, REQUIRED_COLUMNS, type ChromeCookieRow } from '../shared/chrome-sync.ts';

export const COPY_PREFIX = 'chrome-sync-copy-';

export class ChromeStoreError extends Error {
  readonly kind: 'format' | 'unreadable';
  constructor(kind: 'format' | 'unreadable', message: string) {
    super(message);
    this.kind = kind;
  }
}

/** Chromium's default profile: `$XDG_CONFIG_HOME/chromium/Default`, else `~/.config/chromium/Default`. */
export function chromeProfileDir(env: NodeJS.ProcessEnv, home: string): string {
  return path.join(env.XDG_CONFIG_HOME?.trim() || path.join(home, '.config'), 'chromium', 'Default');
}

/** The cookie database under a Chromium profile (or Electron partition) directory; the newer of the two layouts, null if neither. */
export function findCookieStore(dir: string): string | null {
  let best: { file: string; mtime: number } | null = null;
  for (const file of [path.join(dir, 'Network', 'Cookies'), path.join(dir, 'Cookies')]) {
    try {
      const st = fs.statSync(file);
      if (st.isFile() && (!best || st.mtimeMs > best.mtime)) best = { file, mtime: st.mtimeMs };
    } catch {
      /* not there */
    }
  }
  return best?.file ?? null;
}

/** Remove the copies a crashed pass left behind. */
export function sweepCopies(scratchParent: string): void {
  let names: string[];
  try {
    names = fs.readdirSync(scratchParent);
  } catch {
    return;
  }
  for (const n of names) if (n.startsWith(COPY_PREFIX)) fs.rmSync(path.join(scratchParent, n), { recursive: true, force: true });
}

/** The rows of the cookie store at `storePath`, read from a private copy. */
export function readCookieRows(storePath: string, scratchParent: string): ChromeCookieRow[] {
  fs.mkdirSync(scratchParent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(scratchParent, COPY_PREFIX));
  try {
    const copy = path.join(dir, 'Cookies');
    try {
      fs.copyFileSync(storePath, copy);
      for (const suffix of ['-journal', '-wal']) {
        try {
          fs.copyFileSync(storePath + suffix, copy + suffix);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        }
      }
    } catch (e) {
      throw new ChromeStoreError('unreadable', `copy failed (${(e as NodeJS.ErrnoException).code ?? 'error'})`);
    }
    return queryRows(copy);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The slice of better-sqlite3 the reader uses. */
interface StoreDb {
  prepare(sql: string): { get(): unknown; all(): unknown[] };
  close(): void;
}

function queryRows(file: string): ChromeCookieRow[] {
  const Database = loadDatabaseCtor() as unknown as new (file: string, opts: Record<string, unknown>) => StoreDb;
  let db: StoreDb | null = null;
  try {
    db = new Database(file, { fileMustExist: true });
    const version = Number((db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value?: unknown } | undefined)?.value);
    if (!(version >= MIN_STORE_VERSION)) throw new ChromeStoreError('format', `store version ${Number.isFinite(version) ? version : 'unknown'}`);
    const columns = new Set((db.prepare('PRAGMA table_info(cookies)').all() as Array<{ name: string }>).map((c) => c.name));
    const missing = REQUIRED_COLUMNS.filter((c) => !columns.has(c));
    if (missing.length > 0) throw new ChromeStoreError('format', `missing columns: ${missing.join(', ')}`);
    return db.prepare(`SELECT ${REQUIRED_COLUMNS.join(', ')} FROM cookies`).all() as ChromeCookieRow[];
  } catch (e) {
    if (e instanceof ChromeStoreError) throw e;
    const code = (e as { code?: string }).code ?? '';
    throw new ChromeStoreError(code === 'SQLITE_NOTADB' || /no such table/.test((e as Error).message) ? 'format' : 'unreadable', code || 'open failed');
  } finally {
    db?.close();
  }
}

// ── decryption (Linux os_crypt) ──────────────────────────────────────────────

/** `v10`'s built-in secret. */
export const BUILTIN_SECRET = 'peanuts';

export const deriveKey = (secret: string): Buffer => pbkdf2Sync(secret, 'saltysalt', 1, 16, 'sha1');

/** Which secret a row needs; `null` = the value is stored in clear. */
export function encryptionOf(row: ChromeCookieRow): 'v10' | 'v11' | 'unknown' | null {
  const enc = row.encrypted_value as Buffer | null;
  if (!enc || enc.length === 0) return null;
  const tag = enc.subarray(0, 3).toString('latin1');
  return tag === 'v10' || tag === 'v11' ? tag : 'unknown';
}

/** AES-128-CBC, IV of 16 spaces; the plaintext starts with the SHA-256 of the host, checked then dropped. null = this key does not open it. */
export function decryptValue(encrypted: Buffer, hostKey: string, key: Buffer): string | null {
  try {
    const d = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
    const plain = Buffer.concat([d.update(encrypted.subarray(3)), d.final()]);
    const hash = createHash('sha256').update(hostKey).digest();
    if (plain.length < hash.length || !plain.subarray(0, hash.length).equals(hash)) return null;
    return plain.subarray(hash.length).toString('utf8');
  } catch {
    return null;
  }
}
