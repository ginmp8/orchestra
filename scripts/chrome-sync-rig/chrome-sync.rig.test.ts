// #1161 — the synchro Chrome, one test per acceptance criterion, on the product's own modules in a windowless Electron (harness.ts) against a
// fixture Chrome store, a private keyring and a fixture site. `pnpm run test:chrome-sync`.
import '../lib/rig-supervise.mjs';
import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test, type TestContext } from 'node:test';
import { buildHarness, Site, sleep, waitFor, World, WS, WS_EPHEMERAL, type App } from './world.ts';

const site = new Site();
/** A fresh world, closed when its test ends. */
const newWorld = (t: TestContext): World => {
  const w = new World();
  t.after(() => w.destroy());
  return w;
};
const secretValue = (tag: string): string => `${tag}-${randomBytes(9).toString('hex')}`;

before(async () => {
  await buildHarness();
  await site.start();
});
after(() => site.stop());

/** `waitFor` on the app, whose timeout also says what the synchro reported. */
const until = async <T>(app: App, what: string, probe: () => Promise<T | false | null | undefined>, ms = 20_000, every = 100): Promise<T> => {
  try {
    return await waitFor(what, probe, ms, every);
  } catch (e) {
    const log = app.output.split('\n').filter((l) => /chrome-sync|watcher/i.test(l)).slice(-10).join('\n');
    throw new Error(`${(e as Error).message}; status ${JSON.stringify(await app.status())}\n${log}`);
  }
};
const succeeded = (app: App): Promise<unknown> =>
  until(app, 'a successful pass', async () => {
    const s = await app.status();
    return s.lastFailure === null && s.lastSuccessAt !== null;
  }, 45_000);

test('1. with v10 and v11 cookies in the store, the panel opens the fixture site signed in at first start', { timeout: 120_000 }, async (t) => {
  const w = newWorld(t);
  await w.startKeyring();
  const [a, b] = [secretValue('v10'), secretValue('v11')];
  w.store.write(
    { host: 'app.fixture.test', name: 'sid', value: a, httpOnly: true, enc: 'v10' },
    { host: '.fixture.test', name: 'tok', value: b, enc: 'v11' },
  );
  const app = await w.startApp(site);
  await succeeded(app); // the start pass, asked for by nobody
  const page = await app.open();
  assert.ok(page.includes(`sid=${a}`), page);
  assert.ok(page.includes(`tok=${b}`), page);
});

test('2. a cookie changed in the store reaches the running panel without a restart', { timeout: 120_000 }, async (t) => {
  const w = newWorld(t);
  await w.startKeyring();
  w.store.write({ host: 'app.fixture.test', name: 'sid', value: 'before' });
  const app = await w.startApp(site);
  await succeeded(app);
  assert.match(await app.open(), /sid=before/);
  const delays: number[] = [];
  for (const next of ['after', 'again', 'third']) {
    await sleep(1500);
    const t0 = Date.now();
    w.store.write({ host: 'app.fixture.test', name: 'sid', value: next });
    await until(app, `sid=${next}`, async () => (await app.value('sid')) === next, 20_000, 50);
    delays.push(Date.now() - t0);
  }
  assert.match(await app.open(), /sid=third/);
  console.log(`# chrome-sync measured delay, store write → panel: ${delays.join(', ')} ms`);
  assert.ok(Math.max(...delays) < 10_000, `${delays}`);
});

test('3. the newer side wins both ways round, and a panel change stays dated across a restart', { timeout: 180_000 }, async (t) => {
  const w = newWorld(t);
  await w.startKeyring();
  w.store.write({ host: 'app.fixture.test', name: 'sid', value: 'chrome-old', updatedMs: Date.now() - 60_000 });
  let app = await w.startApp(site);
  await succeeded(app);
  const beforePanel = Date.now() - 1;
  await app.open(WS, '/set?name=sid&value=panel-newer'); // the site signs the PANEL in again
  assert.match(await app.open(), /sid=panel-newer/);
  await app.quit();
  // newer than what was copied, older than the panel's change: only the panel's date keeps it out
  w.store.write({ host: 'app.fixture.test', name: 'sid', value: 'chrome-between', updatedMs: beforePanel });

  app = await w.startApp(site);
  await succeeded(app);
  await app.call('pass');
  assert.match(await app.open(), /sid=panel-newer/, 'the older Chrome change does not overwrite the panel change made before the restart');

  w.store.write({ host: 'app.fixture.test', name: 'sid', value: 'chrome-newer' });
  await until(app, 'the newer Chrome cookie', async () => (await app.value('sid')) === 'chrome-newer', 20_000);

  await sleep(100);
  await app.open(WS, '/set?name=sid&value=panel-last');
  await app.call('pass');
  assert.equal(await app.value('sid'), 'panel-last');
});

test('4. a cookie removed from the store stays in the panel, and an expired one is not copied', { timeout: 120_000 }, async (t) => {
  const w = newWorld(t);
  await w.startKeyring();
  w.store.write(
    { host: 'app.fixture.test', name: 'kept', value: 'k' },
    { host: 'app.fixture.test', name: 'other', value: 'o' },
    { host: 'app.fixture.test', name: 'stale', value: 's', expiresMs: Date.now() - 1000 },
  );
  const app = await w.startApp(site);
  await succeeded(app);
  assert.equal(await app.value('stale'), undefined);
  w.store.remove('kept');
  w.store.write({ host: 'app.fixture.test', name: 'other', value: 'o2' }); // proves the pass after the removal ran
  await until(app, 'the pass after the removal', async () => (await app.value('other')) === 'o2', 20_000);
  await app.call('pass');
  assert.equal(await app.value('kept'), 'k');
  assert.match(await app.open(), /kept=k/);
  assert.equal(await app.value('stale'), undefined);

  // a persistent sign-in of the panel, then Chrome's newer SESSION cookie of the same name, then Chrome drops it
  await app.open(WS, '/set?name=held&value=panel');
  await sleep(100);
  w.store.write({ host: 'app.fixture.test', name: 'held', value: 'chrome-session', expiresMs: null });
  await until(app, "Chrome's session cookie", async () => (await app.value('held')) === 'chrome-session', 20_000);
  await app.quit();
  w.store.remove('held');
  const again = await w.startApp(site);
  await succeeded(again);
  assert.match(await again.open(), /held=chrome-session/, 'the sign-in is still there after the restart');
});

test('5. partitioned, host-only, HttpOnly, Secure, SameSite and session cookies keep their attributes', { timeout: 120_000 }, async (t) => {
  const w = newWorld(t);
  await w.startKeyring();
  w.store.write({ host: 'app.fixture.test', name: 'first', value: '1' });
  const app = await w.startApp(site);
  await succeeded(app);
  await app.open(); // a panel is up on the profile BEFORE the rest arrives: its keep-alive sees every write
  const expires = Math.floor(Date.now() / 1000) * 1000 + 86_400_000;
  w.store.write(
    { host: 'app.fixture.test', name: 'hostonly', value: 'a', expiresMs: expires, sameSite: -1 },
    { host: '.fixture.test', name: 'domain', value: 'b', expiresMs: expires, sameSite: 1 },
    { host: 'app.fixture.test', name: 'httponly', value: 'c', httpOnly: true, sameSite: 2 },
    { host: 'app.fixture.test', name: '__Host-secure', value: 'd', secure: true, sameSite: 0, enc: 'v11' },
    { host: 'app.fixture.test', name: 'session', value: 'e', expiresMs: null },
    { host: '.fixture.test', name: 'chips', value: 'f', secure: true, sameSite: 0, partition: 'https://embedder.test' },
    { host: 'app.fixture.test', name: 'sub-path', value: 'g', path: '/app', enc: 'clear' },
  );
  await until(app, 'every cookie', async () => (await app.cookies()).length >= 8, 20_000);
  await sleep(1500); // past the keep-alive's debounce
  const by = new Map((await app.cookies()).map((c) => [c.name, c]));
  const get = (n: string) => by.get(n)!;
  assert.deepEqual([get('hostonly').domain, get('hostonly').sameSite, get('hostonly').expires, get('hostonly').secure], ['app.fixture.test', undefined, expires / 1000, false]);
  assert.deepEqual([get('domain').domain, get('domain').sameSite, get('domain').expires], ['.fixture.test', 'Lax', expires / 1000]);
  assert.deepEqual([get('httponly').httpOnly, get('httponly').sameSite], [true, 'Strict']);
  assert.deepEqual([get('__Host-secure').secure, get('__Host-secure').sameSite, get('__Host-secure').value], [true, 'None', 'd']);
  assert.deepEqual([get('session').session, get('session').expires, get('session').value], [true, -1, 'e']);
  assert.deepEqual([get('chips').partitionKey, get('chips').domain, get('chips').secure], [{ topLevelSite: 'https://embedder.test', hasCrossSiteAncestor: true }, '.fixture.test', true]);
  assert.equal([...(await app.cookies())].filter((c) => c.name === 'chips').length, 1, 'no unpartitioned copy of the partitioned cookie');
  assert.equal(get('sub-path').path, '/app');
});

test('6. the store is only read through a private copy, gone after each pass, a failed pass included', { timeout: 120_000 }, async (t) => {
  const w = newWorld(t);
  await w.startKeyring();
  w.store.write({ host: 'app.fixture.test', name: 'sid', value: 'a' });
  const app = await w.startApp(site);
  await succeeded(app);
  const partition = await app.call<string>('partitionDir', { ws: WS });
  const copies = (): string[] => fs.readdirSync(partition).filter((n) => n.startsWith('chrome-sync-copy-'));
  const seen = new Set<string>();
  const watch = fs.watch(partition, (_e, f) => {
    if (f?.startsWith('chrome-sync-copy-')) seen.add(f);
  });
  const fingerprint = (): string => `${fs.statSync(w.store.file).mtimeMs} ${createHash('sha256').update(fs.readFileSync(w.store.file)).digest('hex')} ${fs.readdirSync(w.chromeDir).sort()}`;

  // the source is read-only on disk: a pass that wrote to it, or opened it for writing, would fail
  const before = fingerprint();
  fs.chmodSync(w.store.file, 0o400);
  fs.chmodSync(w.chromeDir, 0o500);
  try {
    const s = await app.call<{ lastFailure: string | null }>('pass');
    assert.equal(s.lastFailure, null);
    assert.equal(fingerprint(), before);
  } finally {
    fs.chmodSync(w.chromeDir, 0o700);
    fs.chmodSync(w.store.file, 0o600);
  }
  assert.deepEqual(copies(), []);

  w.store.setVersion(20); // a pass that fails after the copy is made
  const failed = await app.call<{ lastFailure: string | null }>('pass');
  assert.match(failed.lastFailure ?? '', /format/);
  await sleep(200);
  assert.deepEqual(copies(), []);
  assert.ok(seen.size >= 2, `the passes copied into the partition directory (${seen.size})`);
  watch.close();
});

test('7. a locked or absent keyring, a missing store or an unknown format never blocks the start, and the synchro resumes by itself', { timeout: 240_000 }, async (t) => {
  const sealed = { host: 'app.fixture.test', name: 'tok', value: 'sealed', enc: 'v11' as const };
  const plain = { host: 'app.fixture.test', name: 'sid', value: 'open' };

  const started = async (w: World, failure: RegExp): Promise<App> => {
    const app = await w.startApp(site);
    assert.ok(app.startMs >= 0 && app.startMs < 1000, `the start call returned in ${app.startMs} ms`);
    assert.match(await app.open(), /cookies:\[/, 'the panel works');
    await until(app, `the failure ${failure}`, async () => failure.test((await app.status()).lastFailure ?? ''), 20_000);
    return app;
  };
  const resumed = async (app: App, name: string, value: string): Promise<void> => {
    await until(app, `${name} once it can (no request, no restart)`, async () => (await app.value(name)) === value, 75_000, 500);
    await succeeded(app);
  };

  await Promise.all([
    (async () => {
      const w = newWorld(t); // locked keyring
      await w.startKeyring();
      w.keyring.lock();
      w.store.write(sealed, plain);
      const app = await started(w, /keyring is locked/);
      assert.equal(await app.value('sid'), 'open', 'what needs no key is copied meanwhile');
      assert.equal((await app.status()).lastSuccessAt, null);
      await w.keyring.unlock();
      await resumed(app, 'tok', 'sealed');
    })(),
    (async () => {
      const w = newWorld(t); // no Secret Service on the bus
      await w.keyring.startBus();
      w.store.write(sealed);
      const app = await started(w, /keyring/i);
      w.keyring.startDaemon();
      w.keyring.storeChromiumSecret(w.secret);
      await resumed(app, 'tok', 'sealed');
    })(),
    (async () => {
      const w = newWorld(t); // no Chrome at all
      await w.keyring.startBus();
      const app = await started(w, /not found/);
      w.store.write(plain);
      await resumed(app, 'sid', 'open');
    })(),
    (async () => {
      const w = newWorld(t); // not a cookie database
      await w.keyring.startBus();
      fs.mkdirSync(w.chromeDir, { recursive: true });
      fs.writeFileSync(w.store.file, 'not a database '.repeat(100));
      const app = await started(w, /format/);
      fs.rmSync(w.store.file);
      w.store.write(plain);
      await resumed(app, 'sid', 'open');
    })(),
  ]);
});

test('8. no cookie value appears in a log, a file outside the profile partition, or an argv', { timeout: 120_000 }, async (t) => {
  const w = newWorld(t);
  await w.startKeyring();
  const values = [secretValue('v10'), secretValue('v11'), secretValue('clear'), secretValue('chips'), secretValue('next')];
  w.store.write(
    { host: 'app.fixture.test', name: 'sid', value: values[0] },
    { host: 'app.fixture.test', name: 'tok', value: values[1], enc: 'v11' },
    { host: 'app.fixture.test', name: 'old', value: values[2], enc: 'clear' },
    { host: '.fixture.test', name: 'chips', value: values[3], secure: true, sameSite: 0, partition: 'https://embedder.test' },
  );

  const argvs = new Set<string>();
  const sampler = setInterval(() => {
    for (const p of fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n))) {
      try {
        argvs.add(fs.readFileSync(`/proc/${p}/cmdline`, 'utf8'));
      } catch { /* gone */ }
    }
  }, 20);
  let app: App;
  try {
    app = await w.startApp(site);
    await succeeded(app);
    w.store.write({ host: 'app.fixture.test', name: 'sid', value: values[4] });
    await until(app, 'the change', async () => (await app.value('sid')) === values[4]);
    w.store.setVersion(20);
    await app.call('pass'); // a failing pass logs its reason
    await app.quit();
  } finally {
    clearInterval(sampler);
  }

  const partitions = path.join(w.userData, 'Partitions');
  const files: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (p === partitions || p === w.chromeDir) continue;
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) files.push(p);
    }
  };
  walk(w.dir);
  const leaks: string[] = [];
  const needles = [...values, w.secret];
  for (const needle of needles) {
    for (const f of files) if (fs.readFileSync(f).includes(needle)) leaks.push(`${needle} in ${f}`);
    if (app.output.includes(needle)) leaks.push(`${needle} in the app's output`);
    for (const a of argvs) if (a.includes(needle)) leaks.push(`${needle} in an argv`);
  }
  assert.deepEqual(leaks, []);
  // the instruments can see what they look for
  const jar = fs.readdirSync(partitions, { recursive: true }).map(String).find((f) => /(^|\/)Cookies$/.test(f));
  assert.ok(jar && fs.readFileSync(path.join(partitions, jar)).includes(values[4]), 'the value is found in the partition itself');
  assert.ok([...argvs].some((a) => a.includes('--ozone-platform=headless')), 'the app\'s argv was sampled');
  assert.match(fs.readFileSync(w.argvLog, 'utf8'), /^search application chromium$/m);
  assert.ok(files.some((f) => /\.log$/.test(f) && fs.readFileSync(f, 'utf8').includes('chrome-sync')), 'the synchro\'s log was searched');
});

test('9. a workspace in navigation éphémère receives nothing', { timeout: 120_000 }, async (t) => {
  const w = newWorld(t);
  await w.startKeyring();
  w.store.write({ host: 'app.fixture.test', name: 'sid', value: 'signed' });
  const app = await w.startApp(site);
  await succeeded(app);
  assert.match(await app.open(WS), /sid=signed/);
  assert.equal(await app.open(WS_EPHEMERAL), 'cookies:[]');
  assert.deepEqual(await app.cookies(WS_EPHEMERAL), []);
  w.store.write({ host: 'app.fixture.test', name: 'late', value: 'l' });
  await until(app, 'a later pass', async () => (await app.value('late')) === 'l', 20_000);
  assert.deepEqual(await app.cookies(WS_EPHEMERAL), []);
});
