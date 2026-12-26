// The pass itself (#1161) on the real store reader and ledger, over a fake panel jar. The whole flow in Electron is
// scripts/chrome-sync-rig (`pnpm run test:chrome-sync`).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { FAILURE } from '../shared/chrome-sync.ts';
import { ChromeStore } from '../../scripts/chrome-sync-rig/world.ts';
import { parseSecretSearch, readChromiumSecret } from './chrome-keyring.ts';
import { createChromeSync, LEDGER_FILE, type ChangedCookie, type ChromeSyncDeps, type PanelCookieJar } from './chrome-sync.ts';
import type { ChromeSyncSettings } from '../shared/chrome-sync-settings.ts';

function setup(secret: ChromeSyncDeps['secret'] = async () => ({ ok: true, secret: 'kr' })) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chrome-sync-'));
  const chromeDir = path.join(dir, 'chrome');
  const partition = path.join(dir, 'partition');
  const writes: Array<{ name: string; value: string }> = [];
  let listener: ((c: ChangedCookie, cause: string, removed: boolean) => void) | null = null;
  const jar: PanelCookieJar = {
    dir: partition,
    // like Electron: our own write comes back as a `changed` event
    set: async (d) => {
      writes.push({ name: d.name, value: d.value });
      listener?.({ name: d.name, value: d.value, domain: d.domain ?? new URL(d.url).hostname, path: d.path }, 'explicit', false);
    },
    setByCdp: async () => [],
    persistent: async () => [],
    sessions: async () => [],
    flush: async () => {},
    watch: (l) => ((listener = l), () => (listener = null)),
  };
  const settings: ChromeSyncSettings = { enabled: true, excludedSites: [] };
  const make = () => createChromeSync({ chromeDir: () => chromeDir, target: () => jar, secret, settings: () => ({ ...settings }), now: () => Date.now(), log: { info: () => {}, warn: () => {} } });
  return {
    dir,
    partition,
    jar,
    writes,
    make,
    settings,
    chrome: new ChromeStore(chromeDir, 'kr'),
    panelStore: new ChromeStore(partition, 'kr'),
    panelSets: (name: string, value: string) => listener!({ name, value, domain: 'a.test', path: '/' }, 'explicit', false),
  };
}

test('a pass copies once, keeps what the panel changed, and dates it across instances', async () => {
  const w = setup();
  w.chrome.write({ host: 'a.test', name: 'sid', value: 'one', updatedMs: Date.now() - 10_000 }, { host: 'a.test', name: 'tok', value: 'two', enc: 'v11' });
  const first = w.make();
  assert.equal((await first.run()).lastFailure, null);
  assert.deepEqual(w.writes.map((x) => x.value).sort(), ['one', 'two']);
  await first.run();
  assert.equal(w.writes.length, 2, 'nothing is written twice');
  w.panelSets('sid', 'panel');
  first.stop();
  const ledger = JSON.parse(fs.readFileSync(path.join(w.partition, LEDGER_FILE), 'utf8'));
  assert.deepEqual(Object.keys(ledger.panel), [JSON.stringify(['a.test', '/', 'sid'])], 'our own writes are not the panel\'s changes');
  assert.doesNotMatch(JSON.stringify(ledger), /one|two|"panel-/, 'no value in the ledger');
  w.chrome.remove('tok');
  // a Chrome change not yet copied, but older than the panel's own
  w.chrome.write({ host: 'a.test', name: 'sid', value: 'between', updatedMs: Date.now() - 5000 });
  await w.make().run();
  assert.equal(w.writes.length, 2, 'the older Chrome cookie does not overwrite the panel change');
});

test('partitioned cookies of one name: none of our own writes is dated as a panel change', async () => {
  const w = setup();
  let listener!: (c: ChangedCookie, cause: string, removed: boolean) => void;
  w.jar.watch = (l) => ((listener = l), () => {});
  w.jar.setByCdp = async (cookies) => {
    for (const c of cookies) listener({ name: String(c.name), value: String(c.value), domain: String(c.domain), path: String(c.path) }, 'inserted', false);
    return [];
  };
  w.chrome.write(
    { host: '.a.test', name: 'chips', value: 'one', expiresMs: null, secure: true, partition: 'https://b.test' },
    { host: '.a.test', name: 'chips', value: 'two', expiresMs: null, secure: true, partition: 'https://c.test' },
  );
  const sync = w.make();
  await sync.run();
  sync.stop();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.partition, LEDGER_FILE), 'utf8')).panel, {});
});

test('one cookie sealed with an old key, or refused by the panel, does not keep the status failing', async () => {
  const w = setup();
  new ChromeStore(path.dirname(w.chrome.file), 'old-key').write({ host: 'a.test', name: 'dead', value: 'x', enc: 'v11' });
  w.chrome.write({ host: 'a.test', name: 'ok', value: '1', enc: 'v11' }, { host: 'a.test', name: 'no', value: '2' });
  w.jar.set = async (d) => {
    if (d.name === 'no') throw new Error('refused');
  };
  w.jar.setByCdp = async (cookies) => cookies.map((_, i) => i);
  const sync = w.make();
  for (const _ of [1, 2]) assert.equal((await sync.run()).lastFailure, null);
});

test('a key that opens nothing is a failure', async () => {
  const w = setup(async () => ({ ok: true, secret: 'wrong' }));
  w.chrome.write({ host: 'a.test', name: 'tok', value: '1', enc: 'v11' });
  assert.equal((await w.make().run()).lastFailure, FAILURE.badKey);
});

test('sign-ins the panel held before the synchro are dated from its own store: an older Chrome cookie does not replace them', async () => {
  const w = setup();
  w.panelStore.write({ host: 'a.test', name: 'sid', value: 'panel', enc: 'clear', updatedMs: Date.now() - 1000 });
  w.chrome.write({ host: 'a.test', name: 'sid', value: 'old', updatedMs: Date.now() - 60_000 }, { host: 'a.test', name: 'new', value: 'n' });
  await w.make().run();
  assert.deepEqual(w.writes.map((x) => x.name), ['new']);
});

test('the status keeps the last success and says the failure in plain words', async () => {
  let locked = false;
  const w = setup(async () => (locked ? { ok: false, reason: 'locked' } : { ok: true, secret: 'kr' }));
  w.chrome.write({ host: 'a.test', name: 'tok', value: '1', enc: 'v11' });
  const sync = w.make();
  const ok = await sync.run();
  assert.ok(ok.lastSuccessAt);
  locked = true;
  w.chrome.write({ host: 'a.test', name: 'tok', value: '2', enc: 'v11' });
  assert.deepEqual(await sync.run(), { lastSuccessAt: ok.lastSuccessAt, lastFailure: FAILURE.keyringLocked });
  fs.rmSync(w.chrome.file);
  assert.equal((await sync.run()).lastFailure, FAILURE.noStore);
  assert.deepEqual(fs.readdirSync(w.partition).filter((n) => n.startsWith('chrome-sync-copy-')), []);
});

test('a request made during a pass gets the next one, which sees what changed meanwhile', async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const w = setup(async () => (await gate, { ok: true, secret: 'kr' }));
  w.chrome.write({ host: 'a.test', name: 'tok', value: '1', enc: 'v11' });
  const sync = w.make();
  const a = sync.run();
  w.chrome.write({ host: 'a.test', name: 'late', value: '2' });
  const b = sync.run();
  assert.equal(sync.run(), b);
  release();
  await a;
  await b;
  assert.ok(w.writes.some((x) => x.name === 'late'));
});

test('a session cookie from Chrome keeps an expiry over a persistent panel cookie, and only there', async () => {
  const w = setup();
  const set: Array<{ name: string; expirationDate?: number }> = [];
  w.jar.set = async (d) => void set.push(d);
  w.jar.persistent = async () => [{ domain: 'a.test', path: '/', name: 'held', expires: Date.now() / 1000 + 60 }];
  w.chrome.write({ host: 'a.test', name: 'held', value: '1', expiresMs: null }, { host: 'a.test', name: 'fresh', value: '2', expiresMs: null });
  await w.make().run();
  const expiry = Object.fromEntries(set.map((d) => [d.name, d.expirationDate]));
  assert.ok(expiry.held! > Date.now() / 1000 + 29 * 86_400, 'at least the keep-alive of the panel');
  assert.equal(expiry.fresh, undefined);
});

test('a missing secret-tool is named, not blamed on the keyring', async () => {
  assert.deepEqual(await readChromiumSecret({ program: '/nonexistent/secret-tool' }), { ok: false, reason: 'no-tool' });
  const w = setup(async () => ({ ok: false, reason: 'no-tool' }));
  w.chrome.write({ host: 'a.test', name: 'tok', value: '1', enc: 'v11' });
  assert.equal((await w.make().run()).lastFailure, FAILURE.keyringNoTool);
});

test('parseSecretSearch: a secret, a locked item, no item, no service', () => {
  assert.deepEqual(parseSecretSearch(0, '[/1]\nlabel = x\nsecret = abc\n', ''), { ok: true, secret: 'abc' });
  assert.deepEqual(parseSecretSearch(0, '[/1]\nlabel = x\n', 'secret-tool: Cannot get secret of a locked object\n'), { ok: false, reason: 'locked' });
  assert.deepEqual(parseSecretSearch(0, '', ''), { ok: false, reason: 'no-key' });
  assert.deepEqual(parseSecretSearch(1, '', 'secret-tool: Cannot autolaunch D-Bus\n'), { ok: false, reason: 'unavailable' });
});

test('off: Chrome is not copied and the status keeps the last real pass; turned off mid-pass, no further write', async () => {
  const w = setup();
  w.chrome.write({ host: 'a.test', name: 'sid', value: 'one' }, { host: 'a.test', name: 'tok', value: 'two' });
  const set = w.jar.set;
  w.jar.set = async (d) => {
    await set(d);
    w.settings.enabled = false;
  };
  const sync = w.make();
  assert.deepEqual(await sync.run(), { lastSuccessAt: null, lastFailure: null }, 'an interrupted pass is not a successful one');
  assert.equal(w.writes.length, 1);
  w.chrome.write({ host: 'a.test', name: 'late', value: 'three' });
  await sync.run();
  assert.equal(w.writes.length, 1);
  w.settings.enabled = true;
  w.jar.set = set;
  assert.notEqual((await sync.run()).lastSuccessAt, null);
  assert.deepEqual(w.writes.map((x) => x.name).sort(), ['late', 'sid', 'tok']);
  sync.stop();
});

test('a site exclu is left out, partitioned cookies included, and comes back once removed', async () => {
  const w = setup();
  const batches: string[] = [];
  w.jar.setByCdp = async (cookies) => (batches.push(...cookies.map((c) => String(c.domain))), []);
  w.settings.excludedSites = ['a.test'];
  w.chrome.write(
    { host: 'a.test', name: 'sid', value: 'one' },
    { host: '.sub.a.test', name: 'chips', value: 'two', secure: true, partition: 'https://b.test' },
    { host: 'c.test', name: 'sid', value: 'three' },
  );
  const sync = w.make();
  assert.equal((await sync.run()).lastFailure, null);
  assert.deepEqual([w.writes.map((x) => x.value), batches], [['three'], []]);
  w.settings.excludedSites = [];
  await sync.run();
  assert.deepEqual([w.writes.map((x) => x.value), batches], [['three', 'one'], ['.sub.a.test']]);
  sync.stop();
});

test('the time of the last successful pass outlives the instance, the synchro off or a pass failing', async () => {
  const w = setup();
  w.chrome.write({ host: 'a.test', name: 'sid', value: 'one' });
  const first = w.make();
  const good = (await first.run()).lastSuccessAt;
  assert.notEqual(good, null);
  first.stop();
  w.settings.enabled = false;
  assert.deepEqual(await w.make().run(), { lastSuccessAt: good, lastFailure: null });
  w.settings.enabled = true;
  w.chrome.setVersion(1);
  assert.deepEqual(await w.make().run(), { lastSuccessAt: good, lastFailure: FAILURE.format });
});

test('a copied session cookie the synchro stops covering gets the keep-alive once, and is not a panel change', async () => {
  const w = setup();
  const written: Array<{ name: string; value: string; expires?: number }> = [];
  w.jar.sessions = async () => w.writes.map((x) => ({ domain: x.name === 'out' ? 'a.test' : 'c.test', path: '/', name: x.name, value: x.value, secure: false, httpOnly: true }));
  w.jar.setByCdp = async (cookies) => (written.push(...(cookies as typeof written)), []);
  w.chrome.write({ host: 'a.test', name: 'out', value: '1', expiresMs: null }, { host: 'c.test', name: 'in', value: '2', expiresMs: null });
  const sync = w.make();
  await sync.run();
  assert.deepEqual(written, []);
  w.settings.excludedSites = ['a.test'];
  await sync.run();
  await sync.run();
  assert.deepEqual(written.map((c) => c.name), ['out']);
  assert.ok((written[0].expires ?? 0) * 1000 > Date.now() + 29 * 86_400_000);
  w.settings.enabled = false;
  await sync.run();
  assert.deepEqual(written.map((c) => c.name), ['out', 'in']);
  sync.stop();
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.partition, LEDGER_FILE), 'utf8')).panel, {});
});

