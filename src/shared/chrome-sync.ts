// Synchro Chrome (#1161, ADR 0019): the PURE rules — the per-cookie decision, the keys, and how a cookie of Chrome's store
// becomes what the panel writes. No Electron, no filesystem: `chrome-sync.test.ts` covers every branch. The pass is main/chrome-sync.ts.

import { PROMOTED_COOKIE_TTL_S } from './browser-cookie-promote.ts';

export type ChromeSameSite = 'unspecified' | 'no_restriction' | 'lax' | 'strict';

/** CHIPS: the top-level site a partitioned cookie belongs to. */
export interface CookiePartitionKey {
  topLevelSite: string;
  hasCrossSiteAncestor: boolean;
}

/** One cookie of Chrome's store, without its value. */
export interface ChromeCookieMeta {
  /** `.example.com` = domain cookie, `example.com` = host-only. */
  hostKey: string;
  name: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: ChromeSameSite;
  /** null = session cookie. */
  expiresAtMs: number | null;
  /** When Chrome last changed it. */
  updatedAtMs: number;
  partitionKey: CookiePartitionKey | null;
  sourceScheme: 'Unset' | 'NonSecure' | 'Secure';
  sourcePort: number;
}

export type ChromeCookie = ChromeCookieMeta & { value: string };

/** What the synchro leaves readable (#1162 shows it in Settings). */
export interface ChromeSyncStatus {
  /** End of the last pass that did everything it had to. */
  lastSuccessAt: number | null;
  /** Why the last pass failed, in plain words; null when it did not. */
  lastFailure: string | null;
}

// ── the per-cookie decision ──────────────────────────────────────────────────

export type CookieSyncDecision =
  | { copy: true }
  | { copy: false; reason: 'missing' | 'expired' | 'panel-newer' | 'already-copied' };

/** Take Chrome's cookie when it is newer than the panel's own last change. Missing from Chrome changes nothing; an expired one is not
 *  copied. There is no « remove » answer: the synchro never removes a cookie from the panel. */
export function decideCookieSync(input: {
  /** null = the cookie is not in Chrome's store. */
  chrome: { updatedAtMs: number; expiresAtMs: number | null } | null;
  /** When the PANEL (a site, the human, an agent — not the synchro) last set or removed it; null = never. */
  panelChangedAtMs: number | null;
  /** Chrome's change time of the copy the synchro already wrote; null = none. */
  copiedUpdatedAtMs?: number | null;
  nowMs: number;
}): CookieSyncDecision {
  const { chrome, panelChangedAtMs, copiedUpdatedAtMs = null, nowMs } = input;
  if (chrome === null) return { copy: false, reason: 'missing' };
  if (chrome.expiresAtMs !== null && chrome.expiresAtMs <= nowMs) return { copy: false, reason: 'expired' };
  if (panelChangedAtMs !== null && chrome.updatedAtMs <= panelChangedAtMs) return { copy: false, reason: 'panel-newer' };
  if (copiedUpdatedAtMs !== null && chrome.updatedAtMs <= copiedUpdatedAtMs) return { copy: false, reason: 'already-copied' };
  return { copy: true };
}

// ── keys ─────────────────────────────────────────────────────────────────────

/** The identity a panel `changed` event carries (Electron's Cookie has no partition key). Domain cookies keep their leading dot. */
export function panelCookieKey(domain: string | undefined, path: string | undefined, name: string): string {
  return JSON.stringify([domain ?? '', path || '/', name]);
}

export function chromeCookieKey(c: Pick<ChromeCookieMeta, 'hostKey' | 'path' | 'name' | 'partitionKey'>): string {
  return JSON.stringify([c.hostKey, c.path || '/', c.name, c.partitionKey?.topLevelSite ?? '', c.partitionKey?.hasCrossSiteAncestor ?? false]);
}

/** A panel SESSION cookie as the CDP reports it. */
export interface PanelSessionCookie {
  domain: string;
  path: string;
  name: string;
  value: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
  partitionKey?: CookiePartitionKey;
  sourceScheme?: ChromeCookieMeta['sourceScheme'];
  sourcePort?: number;
}

/** That cookie with the profile's keep-alive (#400): for one the synchro will not copy again (#1162: off, or a site exclu). */
export function keptCookie(c: PanelSessionCookie, nowMs: number): ChromeCookie {
  return {
    hostKey: c.domain,
    name: c.name,
    value: c.value,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: c.sameSite === 'None' ? 'no_restriction' : c.sameSite === 'Lax' ? 'lax' : c.sameSite === 'Strict' ? 'strict' : 'unspecified',
    expiresAtMs: nowMs + PROMOTED_COOKIE_TTL_S * 1000,
    updatedAtMs: nowMs,
    partitionKey: c.partitionKey ?? null,
    sourceScheme: c.sourceScheme ?? 'Unset',
    sourcePort: c.sourcePort ?? -1,
  };
}

/** A panel cookie that has an expiry, as the CDP reports it (`expires` in seconds). */
export interface HeldCookie {
  domain: string;
  path: string;
  name: string;
  partitionKey?: CookiePartitionKey;
  expires: number;
}

/** Over a persistent panel cookie, Chrome's SESSION value keeps an expiry (at least the #400 keep-alive's), or the panel would lose the
 *  sign-in at the next restart once Chrome no longer holds it. */
export function expiryOverHeld(heldExpiresSec: number, nowMs: number): number {
  return Math.max(heldExpiresSec * 1000, nowMs + PROMOTED_COOKIE_TTL_S * 1000);
}

// ── Chrome's row format ──────────────────────────────────────────────────────

/** Chrome stores microseconds since 1601-01-01. */
export function chromeTimeToMs(us: number): number {
  return Math.round(us / 1000) - 11_644_473_600_000;
}

/** Database version that prefixes the plaintext with the host's SHA-256 (Chromium 130+); older stores are an unknown format. */
export const MIN_STORE_VERSION = 24;

export const REQUIRED_COLUMNS = [
  'host_key', 'name', 'value', 'encrypted_value', 'path', 'expires_utc', 'is_secure', 'is_httponly', 'has_expires', 'samesite',
  'last_update_utc', 'creation_utc', 'top_frame_site_key', 'has_cross_site_ancestor', 'source_scheme', 'source_port',
] as const;

export type ChromeCookieRow = Record<(typeof REQUIRED_COLUMNS)[number], unknown>;

export function sameSiteFromChrome(v: number): ChromeSameSite {
  return v === 0 ? 'no_restriction' : v === 1 ? 'lax' : v === 2 ? 'strict' : 'unspecified';
}

export function cookieMetaFromRow(row: ChromeCookieRow): ChromeCookieMeta {
  const num = (v: unknown): number => Number(v) || 0;
  const persistent = num(row.has_expires) !== 0 && num(row.expires_utc) !== 0;
  const site = String(row.top_frame_site_key ?? '');
  const scheme = num(row.source_scheme);
  return {
    hostKey: String(row.host_key),
    name: String(row.name),
    path: String(row.path || '/'),
    secure: num(row.is_secure) !== 0,
    httpOnly: num(row.is_httponly) !== 0,
    sameSite: sameSiteFromChrome(Number(row.samesite)),
    expiresAtMs: persistent ? chromeTimeToMs(num(row.expires_utc)) : null,
    updatedAtMs: chromeTimeToMs(num(row.last_update_utc) || num(row.creation_utc)),
    partitionKey: site ? { topLevelSite: site, hasCrossSiteAncestor: num(row.has_cross_site_ancestor) !== 0 } : null,
    sourceScheme: scheme === 2 ? 'Secure' : scheme === 1 ? 'NonSecure' : 'Unset',
    sourcePort: Number(row.source_port ?? -1),
  };
}

// ── what the panel writes ────────────────────────────────────────────────────

const hostOf = (c: ChromeCookieMeta): string => c.hostKey.replace(/^\./, '');
const urlOf = (c: ChromeCookieMeta): string => `${c.secure || c.sourceScheme === 'Secure' ? 'https' : 'http'}://${hostOf(c)}${c.path}`;
const isDomainCookie = (c: ChromeCookieMeta): boolean => c.hostKey.startsWith('.');

/** `Electron.CookiesSetDetails`. `sameSite` is always passed: Electron defaults an omitted one to `lax`. */
export interface PanelCookieDetails {
  url: string;
  name: string;
  value: string;
  domain?: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: ChromeSameSite;
  /** Seconds. Omitted = session cookie. */
  expirationDate?: number;
}

export function panelDetailsFor(c: ChromeCookie): PanelCookieDetails {
  const out: PanelCookieDetails = {
    url: urlOf(c),
    name: c.name,
    value: c.value,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: c.sameSite,
  };
  if (isDomainCookie(c)) out.domain = c.hostKey;
  if (c.expiresAtMs !== null) out.expirationDate = c.expiresAtMs / 1000;
  return out;
}

/** CDP `Network.setCookie`: the way to write a partitioned cookie (Electron's `cookies.set` has no partition key). */
export function cdpCookieFor(c: ChromeCookie): Record<string, unknown> {
  const sameSite = c.sameSite === 'no_restriction' ? 'None' : c.sameSite === 'lax' ? 'Lax' : c.sameSite === 'strict' ? 'Strict' : undefined;
  return {
    name: c.name,
    value: c.value,
    url: urlOf(c),
    ...(isDomainCookie(c) ? { domain: c.hostKey } : {}),
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    ...(sameSite ? { sameSite } : {}),
    ...(c.expiresAtMs !== null ? { expires: c.expiresAtMs / 1000 } : {}),
    ...(c.partitionKey ? { partitionKey: c.partitionKey } : {}),
    sourceScheme: c.sourceScheme,
    sourcePort: c.sourcePort,
  };
}

// ── failures, in plain words ─────────────────────────────────────────────────

export const FAILURE = {
  noProfile: 'The profil principal is not available yet.',
  noStore: 'Chrome\'s cookie store was not found (Chromium\'s default profile).',
  unreadable: 'Chrome\'s cookie store could not be read.',
  format: 'Chrome\'s cookie store has a format this version does not read.',
  keyringLocked: 'The keyring is locked: the sign-ins it protects will be copied once it is unlocked.',
  keyringUnavailable: 'No keyring answers, so the sign-ins it protects cannot be copied yet.',
  keyringNoTool: '`secret-tool` is not installed (package libsecret-tools, or libsecret on Fedora), so the sign-ins the keyring protects cannot be copied.',
  keyringNoKey: 'The keyring holds no Chromium key, so the sign-ins it protects cannot be copied.',
  badKey: 'Chrome\'s cookie store does not open with the key at hand.',
  rejected: 'The panel refused every cookie the synchro tried to write.',
  internal: 'The pass failed; see the log.',
  isolated: 'Off in an isolated (dev or test) instance.',
} as const;
