// #1163 — connexion assistée: the pure rules (site match, `op` JSON, outcomes, secret scrubbing). No Electron, no I/O.

export interface SignInItemUrl {
  href: string;
}
export interface SignInItem {
  id: string;
  title: string;
  username: string;
  /** `user_uuid` of the `op` account the item lives in (what `--account` takes). */
  accountId: string;
  /** What the human reads: the account's email and sign-in address. */
  account: string;
  urls: string[];
}

export interface SignInCandidate {
  id: string;
  title: string;
  username: string;
  account: string;
}

export type SignInStatus =
  | 'signed-in'
  | 'candidates'
  | 'no-match'
  | 'mismatch'
  | 'refused'
  | 'timeout'
  | 'locked'
  | 'op-missing'
  | 'op-failed'
  | 'no-field'
  | 'rejected'
  | 'busy';

export interface SignInOutcome {
  status: SignInStatus;
  message: string;
  /** The host of the page the request was for. */
  site?: string;
  /** `candidates` only. */
  candidates?: SignInCandidate[];
  /** What was filled, by kind (never a value). */
  filled?: string[];
}

/** One exit code per outcome the agent can act on; 0 only for a sign-in. */
export const SIGNIN_EXIT: Readonly<Record<SignInStatus, number>> = {
  'signed-in': 0,
  candidates: 2,
  'no-match': 3,
  mismatch: 4,
  refused: 5,
  timeout: 6,
  locked: 7,
  'op-missing': 8,
  'op-failed': 9,
  'no-field': 10,
  rejected: 11,
  busy: 12,
};

// ── the site match ──────────────────────────────────────────────────────────────

interface Site {
  scheme: 'http' | 'https';
  host: string;
  /** '' = the scheme's default port. */
  port: string;
}

/** A web address as 1Password stores it (`example.com`, `https://example.com/login`); null when it names no web site. */
export function siteOf(address: string): Site | null {
  const raw = address.trim();
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return null;
  return { scheme: u.protocol === 'http:' ? 'http' : 'https', host, port: u.port };
}

const isIp = (h: string): boolean => h.startsWith('[') || /^\d{1,3}(\.\d{1,3}){3}$/.test(h);
export const isLoopbackHost = (h: string): boolean => h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || /^127(\.\d{1,3}){3}$/.test(h);
const bare = (h: string): string => (h.startsWith('www.') ? h.slice(4) : h);

/**
 * May the item saved for `itemUrl` be filled on the page at `pageUrl`? The page's host is the item's host or a sub-domain of it
 * (`www.` ignored) — never the other way round, never a sibling. A secret saved for https is not sent over http, and a port named
 * by the item (or a local address) must be the page's.
 */
export function urlMatchesPage(itemUrl: string, pageUrl: string): boolean {
  if (!/^https?:\/\//i.test(pageUrl)) return false;
  const item = siteOf(itemUrl);
  const page = siteOf(pageUrl);
  if (!item || !page) return false;
  if (page.scheme === 'http' && item.scheme === 'https' && !isLoopbackHost(page.host)) return false;
  if (item.port !== '' && item.port !== page.port) return false;
  if (isLoopbackHost(page.host) && item.port !== page.port) return false;
  const a = bare(item.host);
  const b = bare(page.host);
  if (a === b) return true;
  // A sub-domain only of a real domain name: never of an IP, a single label (`com`, `localhost`) or an address literal.
  if (isIp(a) || isIp(b) || !a.includes('.')) return false;
  return b.endsWith(`.${a}`);
}

export const itemMatchesPage = (item: Pick<SignInItem, 'urls'>, pageUrl: string): boolean => item.urls.some((u) => urlMatchesPage(u, pageUrl));

/** The site as the human reads it in the pending notice: host, with its port when it is not the default one. */
export function siteLabel(pageUrl: string): string {
  try {
    const u = new URL(pageUrl);
    return u.host;
  } catch {
    return pageUrl;
  }
}

export const toCandidate = (i: SignInItem): SignInCandidate => ({ id: i.id, title: i.title, username: i.username, account: i.account });

/** The item the agent named among the site's candidates: its id, else its title or username when that names exactly one. */
export function pickNamed(candidates: readonly SignInItem[], name: string): SignInItem[] {
  const byId = candidates.filter((c) => c.id === name);
  if (byId.length) return byId.slice(0, 1);
  const n = name.toLowerCase();
  const byTitle = candidates.filter((c) => c.title.toLowerCase() === n);
  if (byTitle.length) return byTitle;
  return candidates.filter((c) => c.username.toLowerCase() === n);
}

// ── `op` JSON ───────────────────────────────────────────────────────────────────

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/** What may go on an `op` command line. Ids come from `op` itself; anything else is dropped rather than quoted. */
export const isOpId = (id: string): boolean => /^[A-Za-z0-9_-]{1,64}$/.test(id);

export interface OpAccount {
  id: string;
  label: string;
}

export function parseAccounts(json: string): OpAccount[] {
  const list: unknown = JSON.parse(json || '[]');
  if (!Array.isArray(list)) throw new Error('not a list');
  return list
    .map((a) => {
      const o = rec(a);
      return { id: str(o.user_uuid) || str(o.account_uuid), label: [str(o.email), str(o.url)].filter(Boolean).join(' · ') };
    })
    .filter((a) => isOpId(a.id));
}

export function parseItems(json: string, account: OpAccount): SignInItem[] {
  const list: unknown = JSON.parse(json || '[]');
  if (!Array.isArray(list)) throw new Error('not a list');
  return list
    .map((i) => {
      const o = rec(i);
      const urls = Array.isArray(o.urls) ? o.urls.map((u) => str(rec(u).href)).filter(Boolean) : [];
      return { id: str(o.id), title: str(o.title), username: str(o.additional_information), accountId: account.id, account: account.label, urls };
    })
    .filter((i) => isOpId(i.id) && i.urls.length > 0);
}

export interface SignInSecrets {
  username: string;
  password: string;
  hasOtp: boolean;
}

export function parseSecrets(json: string): SignInSecrets {
  const o = rec(JSON.parse(json));
  const fields = Array.isArray(o.fields) ? o.fields.map(rec) : [];
  const value = (purpose: string, id: string): string => str((fields.find((f) => str(f.purpose) === purpose) ?? fields.find((f) => str(f.id) === id) ?? {}).value);
  return { username: value('USERNAME', 'username'), password: value('PASSWORD', 'password'), hasOtp: fields.some((f) => str(f.type) === 'OTP') };
}

/** What `op` said when a command failed (its stderr), as an outcome. Its text carries no secret. */
export function classifyOpFailure(stderr: string): { status: SignInStatus; message: string } {
  const s = stderr.toLowerCase();
  const said = stderr.trim().split('\n')[0]?.replace(/^\[ERROR\] [\d/]+ [\d:]+ /, '').slice(0, 200) ?? '';
  if (/authorization prompt dismissed|authorization denied|request (was )?(denied|rejected)|user (denied|rejected|dismissed|cancel)/.test(s)) {
    return { status: 'refused', message: 'the approval was refused in 1Password. Tell the human; do not retry.' };
  }
  if (/authorization (prompt )?timed? ?out|timed out waiting/.test(s)) {
    return { status: 'timeout', message: 'nobody approved in 1Password in time. Tell the human; do not retry.' };
  }
  if (/locked|not currently signed in|not signed in|no accounts? (configured|found)|connect(ing)? to the 1password (desktop )?app|connect to 1password|sign ?in to 1password/.test(s)) {
    return { status: 'locked', message: `1Password is locked or signed out${said ? ` (op: ${said})` : ''}. Ask the human to unlock it, then run the command again.` };
  }
  return { status: 'op-failed', message: `op failed${said ? `: ${said}` : ''}` };
}

// ── secret scrubbing (what leaves the app: CDP replies, events, the CDP trace) ──

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const REDACTED = '<redacted>';

/** Every form a submitted value takes on the wire. */
function formsOf(secret: string): string[] {
  const form = new URLSearchParams({ v: secret }).toString().slice(2);
  return [...new Set([secret, encodeURIComponent(secret), form, JSON.stringify(secret).slice(1, -1)])];
}

/**
 * Replaces filled secrets in everything that leaves the app. A short secret (a one-time code, a PIN) is replaced only when it
 * stands alone, so a run of digits inside an id or a base64 blob is left alone.
 */
export class SecretScrubber {
  private patterns: RegExp[] = [];
  private readonly seen = new Set<string>();

  add(secret: string): void {
    if (secret.length < 3 || this.seen.has(secret)) return;
    this.seen.add(secret);
    for (const f of formsOf(secret)) this.patterns.push(new RegExp(f.length < 10 ? `(?<![A-Za-z0-9])${escapeRe(f)}(?![A-Za-z0-9])` : escapeRe(f), 'g'));
    this.patterns.sort((a, b) => b.source.length - a.source.length);
  }

  get empty(): boolean {
    return this.patterns.length === 0;
  }

  text(s: string): string {
    let out = s;
    for (const p of this.patterns) out = out.replace(p, REDACTED);
    return out;
  }

  /** `s` with its secrets replaced, also when it is base64 (CDP request bodies: `postDataEntries[].bytes`, `base64Encoded` bodies). */
  private string(s: string, encoded: boolean): string {
    const plain = this.text(s);
    if (plain !== s) return plain;
    if (!encoded || s.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(s)) return s;
    const decoded = Buffer.from(s, 'base64').toString('utf8');
    const clean = this.text(decoded);
    return clean === decoded ? s : Buffer.from(clean, 'utf8').toString('base64');
  }

  /** A deep copy of a JSON-like message with every secret replaced (the message itself is untouched). */
  value<T>(v: T): T {
    if (this.empty) return v;
    const walk = (x: unknown, encoded: boolean): unknown => {
      if (typeof x === 'string') return this.string(x, encoded);
      if (Array.isArray(x)) return x.map((y) => walk(y, encoded));
      if (!x || typeof x !== 'object') return x;
      const o = x as Record<string, unknown>;
      return Object.fromEntries(Object.entries(o).map(([k, y]) => [k, walk(y, k === 'bytes' || (k === 'body' && o.base64Encoded === true))]));
    };
    return walk(v, false) as T;
  }
}
