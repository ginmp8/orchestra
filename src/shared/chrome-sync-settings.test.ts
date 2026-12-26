import test from 'node:test';
import assert from 'node:assert/strict';
import { checkNewSite, isSiteExcluded, normalizeSite, parseChromeSyncSettings, siteCovers } from './chrome-sync-settings.ts';

const site = (raw: unknown) => {
  const c = normalizeSite(raw);
  return c.ok ? c.site : `refused:${c.reason}`;
};

test('a typed or pasted site is stored as a host name', () => {
  assert.equal(site(' Example.COM. '), 'example.com');
  assert.equal(site('*.example.com'), 'example.com');
  assert.equal(site('.example.com'), 'example.com');
  assert.equal(site('https://app.example.com:8443/login?next=/'), 'app.example.com');
  assert.equal(site('bücher.example'), 'xn--bcher-kva.example');
  assert.equal(site('localhost'), 'localhost');
  assert.equal(site('127.0.0.1'), '127.0.0.1');
});

test('what is no site is refused', () => {
  for (const raw of ['com', 'two words.com', 'example.com/path', 'me@example.com', 'example.com:80', 'ftp://example.com', 'a..b', '-a.com', 'https://', '*', '123', '1.1', '0x7f.1']) {
    assert.equal(site(raw), 'refused:invalid', raw);
  }
  for (const raw of ['', '   ', undefined, 7]) assert.equal(site(raw), 'refused:empty', String(raw));
});

test('a site covers itself and its subdomains, not its look-alikes or its parent', () => {
  for (const d of ['example.com', '.example.com', 'a.b.example.com', 'APP.Example.com']) assert.ok(siteCovers('example.com', d), d);
  for (const d of ['notexample.com', 'example.com.evil.test', 'example.org', 'com']) assert.ok(!siteCovers('example.com', d), d);
  assert.ok(isSiteExcluded('.x.test', ['a.test', 'x.test']) && !isSiteExcluded('y.test', ['x.test']));
});

test('excluding a subdomain keeps out the parent-domain cookie it is sent, not the parent’s host-only one or a sibling’s', () => {
  const out = (d: string) => isSiteExcluded(d, ['www.example.com']);
  for (const d of ['.example.com', '.www.example.com', 'www.example.com', 'a.www.example.com']) assert.ok(out(d), d);
  for (const d of ['example.com', 'app.example.com', '.app.example.com', '.ample.com', '.other.test']) assert.ok(!out(d), d);
});

test('adding a covered site is a duplicate; adding the wider one is not', () => {
  const covered = checkNewSite('app.example.com', ['example.com']);
  assert.ok(!covered.ok && covered.reason === 'duplicate' && covered.message.includes('example.com'));
  assert.ok(checkNewSite('example.com', ['app.example.com']).ok);
});

test('a settings file that is not one is null; a bad entry is dropped', () => {
  assert.equal(parseChromeSyncSettings('{'), null);
  assert.equal(parseChromeSyncSettings('{"enabled":"yes","excludedSites":[]}'), null);
  assert.equal(parseChromeSyncSettings('null'), null);
  assert.deepEqual(parseChromeSyncSettings('{"enabled":false,"excludedSites":["A.test",3,"com","a.test"]}'), { enabled: false, excludedSites: ['a.test'] });
});
