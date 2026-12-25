// #1162 — the PURE rules of the synchro Chrome's settings: on / off and the sites exclus. No Electron, no fs.
// The host half is main/chrome-sync-settings.ts.

export interface ChromeSyncSettings {
  enabled: boolean;
  /** Normalized host names; each covers its subdomains. */
  excludedSites: string[];
}

export type SiteRefusal = 'empty' | 'invalid' | 'duplicate';
export type SiteCheck = { ok: true; site: string } | { ok: false; reason: SiteRefusal; message: string };

const LABEL = /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/;

/** The host name a typed (or pasted) site stands for, or why it is refused. A pasted http(s) URL keeps its host. */
export function normalizeSite(raw: unknown): SiteCheck {
  const typed = typeof raw === 'string' ? raw.trim() : '';
  if (!typed) return { ok: false, reason: 'empty', message: 'Enter a site, for example example.com.' };
  const invalid: SiteCheck = { ok: false, reason: 'invalid', message: `“${typed}” is not a site name. Enter a domain, for example example.com.` };
  if (/\s/.test(typed)) return invalid;
  let host: string;
  if (/^https?:\/\//i.test(typed)) {
    try {
      host = new URL(typed).hostname;
    } catch {
      return invalid;
    }
  } else {
    // A bare name: no path, port, user or query. `*.` / `.` are the cookie-domain ways to write "and its subdomains".
    const bare = typed.replace(/^\*?\./, '');
    if (/[/\\:@?#%]/.test(bare)) return invalid;
    try {
      host = new URL(`http://${bare}`).hostname; // lower case + punycode
    } catch {
      return invalid;
    }
    // The URL parser reads a number as an IPv4 address (`123` → `0.0.0.123`): only a full address is one.
    if (/^\d+(\.\d+){3}$/.test(host) && bare.replace(/\.$/, '') !== host) return invalid;
  }
  host = host.replace(/\.$/, '');
  const labels = host.split('.');
  // One label would be a whole top-level domain (`com`); only `localhost` is a site by itself.
  if (host.length > 253 || (labels.length < 2 && host !== 'localhost') || !labels.every((l) => LABEL.test(l))) return invalid;
  return { ok: true, site: host };
}

/** Does `site` cover a cookie's domain (`.example.com`, `app.example.com`)? Itself and its subdomains. */
export function siteCovers(site: string, cookieDomain: string): boolean {
  const d = cookieDomain.toLowerCase().replace(/^\./, '').replace(/\.$/, '');
  return d === site || d.endsWith(`.${site}`);
}

/** Is this cookie left out of the synchro? The excluded site's own and its subdomains', AND a parent domain's cookie
 *  (leading dot): the site is sent it, so copying it would replace the panel's sign-in there. */
export function isSiteExcluded(cookieDomain: string, excludedSites: readonly string[]): boolean {
  const d = cookieDomain.toLowerCase();
  return excludedSites.some((s) => siteCovers(s, d) || (d.startsWith('.') && s.endsWith(d)));
}

/** A site to ADD: normalized, and neither listed already nor covered by a listed one. */
export function checkNewSite(raw: unknown, excludedSites: readonly string[]): SiteCheck {
  const check = normalizeSite(raw);
  if (!check.ok) return check;
  if (excludedSites.includes(check.site)) return { ok: false, reason: 'duplicate', message: `“${check.site}” is already excluded.` };
  const cover = excludedSites.find((s) => siteCovers(s, check.site));
  if (cover) return { ok: false, reason: 'duplicate', message: `“${check.site}” is already excluded by “${cover}”, which covers its subdomains.` };
  return check;
}

/** What the settings file holds, or null when it is not one. Entries that are no site are dropped. */
export function parseChromeSyncSettings(text: string): ChromeSyncSettings | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const { enabled, excludedSites } = raw as Record<string, unknown>;
  if (typeof enabled !== 'boolean' || !Array.isArray(excludedSites)) return null;
  const sites = excludedSites.map(normalizeSite).flatMap((c) => (c.ok ? [c.site] : []));
  return { enabled, excludedSites: [...new Set(sites)] };
}
