import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cdpCookieFor, chromeTimeToMs, cookieMetaFromRow, decideCookieSync, panelDetailsFor, type ChromeCookie, type ChromeCookieRow } from './chrome-sync.ts';

const NOW = 1_800_000_000_000;
const at = (updatedAtMs: number, expiresAtMs: number | null = NOW + 1000) => ({ updatedAtMs, expiresAtMs });

test('decideCookieSync: the newer side wins; missing changes nothing; expired is not copied', () => {
  const d = (chrome: Parameters<typeof decideCookieSync>[0]['chrome'], panelChangedAtMs: number | null, copiedUpdatedAtMs: number | null = null) =>
    decideCookieSync({ chrome, panelChangedAtMs, copiedUpdatedAtMs, nowMs: NOW });
  assert.deepEqual(d(at(NOW - 10), null), { copy: true });
  assert.deepEqual(d(at(NOW - 10), NOW - 20), { copy: true });
  assert.deepEqual(d(at(NOW - 20), NOW - 10), { copy: false, reason: 'panel-newer' });
  assert.deepEqual(d(at(NOW - 20), NOW - 20), { copy: false, reason: 'panel-newer' });
  assert.deepEqual(d(null, null), { copy: false, reason: 'missing' });
  assert.deepEqual(d(at(NOW - 10, NOW), null), { copy: false, reason: 'expired' });
  assert.deepEqual(d(at(NOW - 10, null), null), { copy: true }, 'a session cookie never expires here');
  assert.deepEqual(d(at(NOW - 10), null, NOW - 10), { copy: false, reason: 'already-copied' });
  assert.deepEqual(d(at(NOW - 5), null, NOW - 10), { copy: true });
});

const row = (over: Partial<ChromeCookieRow> = {}): ChromeCookieRow => ({
  host_key: '.a.test', name: 'n', value: '', encrypted_value: Buffer.alloc(0), path: '/', expires_utc: 13_450_000_000_000_000, is_secure: 1,
  is_httponly: 0, has_expires: 1, samesite: -1, last_update_utc: 13_400_000_000_000_000, creation_utc: 13_300_000_000_000_000,
  top_frame_site_key: '', has_cross_site_ancestor: 0, source_scheme: 2, source_port: 443, ...over,
});

test('a row keeps its attributes into the panel write: domain, unspecified SameSite, session, partition', () => {
  assert.equal(chromeTimeToMs(11_644_473_600_000_000), 0);
  const c: ChromeCookie = { ...cookieMetaFromRow(row()), value: 'v' };
  const d = panelDetailsFor(c);
  assert.deepEqual([d.url, d.domain, d.sameSite, d.secure, d.expirationDate !== undefined], ['https://a.test/', '.a.test', 'unspecified', true, true]);
  const session: ChromeCookie = { ...cookieMetaFromRow(row({ host_key: 'a.test', has_expires: 0, expires_utc: 0, is_secure: 0, source_scheme: 1 })), value: 'v' };
  const s = panelDetailsFor(session);
  assert.deepEqual([s.url, 'domain' in s, 'expirationDate' in s], ['http://a.test/', false, false]);
  const chips: ChromeCookie = { ...cookieMetaFromRow(row({ top_frame_site_key: 'https://b.test', has_cross_site_ancestor: 1, samesite: 0 })), value: 'v' };
  const p = cdpCookieFor(chips);
  assert.deepEqual([p.partitionKey, p.sameSite, p.sourceScheme], [{ topLevelSite: 'https://b.test', hasCrossSiteAncestor: true }, 'None', 'Secure']);
});
