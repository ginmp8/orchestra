// #1162 — one test per acceptance criterion, from what Settings > Browser invokes (the app window's `window.orchestra`, real preload + IPC) to
// the panel's cookies, on the product's modules wired as index.ts wires them (harness.ts), a fixture Chrome store and a fixture site.
// Part of `pnpm run test:chrome-sync`. The dialog's clicks and lines on screen: scripts/e2e-chrome-sync-settings.mjs.
import '../lib/rig-supervise.mjs';
import assert from 'node:assert/strict';
import { after, before, test, type TestContext } from 'node:test';
import { buildHarness, Site, sleep, waitFor, World, WS, type App } from './world.ts';

const site = new Site();
const newWorld = async (t: TestContext): Promise<World> => {
  const w = new World();
  t.after(() => w.destroy());
  await w.startKeyring();
  return w;
};

before(async () => {
  await buildHarness();
  await site.start();
});
after(() => site.stop());

interface View {
  enabled: boolean;
  excludedSites: string[];
  lastSuccessAt: number | null;
  lastFailure: string | null;
}
type Result = { ok: boolean; reason?: string; message?: string; view: View };
const settings = <T = Result>(app: App, method: string, arg?: unknown): Promise<T> =>
  app.call<T>('settings', (arg === undefined ? { method } : { method, arg }) as Record<string, string>);
const view = (app: App): Promise<View> => settings<View>(app, 'chromeSyncState');
const succeeded = (app: App): Promise<unknown> =>
  waitFor('a successful pass', async () => {
    const v = await view(app);
    return v.lastFailure === null && v.lastSuccessAt !== null;
  }, 45_000);
const becomes = (app: App, name: string, value: string, ms = 20_000): Promise<unknown> =>
  waitFor(`${name}=${value} in the panel`, async () => (await app.value(name)) === value, ms, 50);

test('1. off stops the synchro and survives a restart; turning it on runs a pass at once', { timeout: 180_000 }, async (t) => {
  const w = await newWorld(t);
  w.store.write({ host: 'app.fixture.test', name: 'sid', value: 'first' });
  let app = await w.startApp(site);
  await succeeded(app);
  assert.equal((await settings(app, 'chromeSyncSetEnabled', false)).view.enabled, false);
  w.store.write({ host: 'app.fixture.test', name: 'sid', value: 'while-off' });
  await sleep(8000); // a change reaches a running panel in under 10 s, usually ~1 s
  await app.call('pass');
  assert.equal(await app.value('sid'), 'first');
  const good = (await view(app)).lastSuccessAt;
  assert.notEqual(good, null);
  await app.quit();

  app = await w.startApp(site);
  assert.equal((await view(app)).enabled, false, 'off survived the restart');
  await sleep(3000); // the start pass has had its turn
  assert.equal((await view(app)).lastSuccessAt, good, 'the last successful pass is still shown, off and restarted');
  assert.equal(await app.value('sid'), 'first');
  const t0 = Date.now();
  await settings(app, 'chromeSyncSetEnabled', true); // nothing changes in the store: only a pass asked for can bring it
  await becomes(app, 'sid', 'while-off', 5000);
  t.diagnostic(`turned on → panel: ${Date.now() - t0} ms`);
});

test('2. Settings reads the time of the last successful pass and, after a failure, its reason in plain words', { timeout: 120_000 }, async (t) => {
  const w = await newWorld(t);
  w.store.write({ host: 'app.fixture.test', name: 'sid', value: 'ok' });
  const t0 = Date.now();
  const app = await w.startApp(site);
  await succeeded(app);
  const good = (await view(app)).lastSuccessAt as number;
  assert.ok(good >= t0 && good <= Date.now(), `${good}`);
  w.store.setVersion(1);
  await app.call('pass');
  const bad = await view(app);
  assert.equal(bad.lastFailure, 'Chrome\'s cookie store has a format this version does not read.');
  assert.ok((bad.lastSuccessAt as number) >= good, 'the last success stays readable');
});

test('3. an added site covers its subdomains: their later changes in Chrome no longer reach the panel', { timeout: 120_000 }, async (t) => {
  const w = await newWorld(t);
  w.store.write({ host: 'app.fixture.test', name: 'sid', value: 'before' }, { host: 'other.example', name: 'ctl', value: 'before' });
  const app = await w.startApp(site);
  await succeeded(app);
  await becomes(app, 'sid', 'before');
  assert.ok((await settings(app, 'chromeSyncExclude', 'fixture.test')).ok);
  w.store.write({ host: 'app.fixture.test', name: 'sid', value: 'after' }, { host: 'other.example', name: 'ctl', value: 'after' });
  await becomes(app, 'ctl', 'after'); // the pass that saw the store's change ran
  await app.call('pass');
  assert.equal(await app.value('sid'), 'before');
});

test('4. excluding a site leaves the panel\'s sign-in there; removing it from the list resumes the synchro', { timeout: 120_000 }, async (t) => {
  const w = await newWorld(t);
  w.store.write({ host: 'app.fixture.test', name: 'sid', value: 'chrome' });
  const app = await w.startApp(site);
  await succeeded(app);
  await becomes(app, 'sid', 'chrome');
  await settings(app, 'chromeSyncExclude', 'app.fixture.test');
  await app.open(WS, '/set?name=sid&value=panel'); // the site signs the PANEL in
  w.store.write({ host: 'app.fixture.test', name: 'sid', value: 'chrome-later' });
  await app.call('pass');
  assert.match(await app.open(), /sid=panel/);
  assert.ok((await settings(app, 'chromeSyncInclude', 'app.fixture.test')).ok);
  await becomes(app, 'sid', 'chrome-later', 5000);
  w.store.write({ host: 'app.fixture.test', name: 'sid', value: 'chrome-next' });
  await becomes(app, 'sid', 'chrome-next');
});

for (const [how, method, arg] of [
  ['its site is excluded', 'chromeSyncExclude', 'fixture.test'],
  ['the synchro is off', 'chromeSyncSetEnabled', false],
] as const) {
  test(`a sign-in copied as a session cookie survives a restart once ${how}`, { timeout: 180_000 }, async (t) => {
    const w = await newWorld(t);
    w.store.write({ host: 'app.fixture.test', name: 'sid', value: 'sess', expiresMs: null });
    let app = await w.startApp(site);
    await succeeded(app);
    await becomes(app, 'sid', 'sess');
    assert.ok((await settings(app, method, arg)).ok);
    await waitFor('the keep-alive on the copied sign-in', async () => (await app.cookies()).find((c) => c.name === 'sid')?.session === false, 10_000);
    await app.quit();
    app = await w.startApp(site);
    assert.match(await app.open(), /sid=sess/);
  });
}

test('5. an invalid or duplicate site is refused with the reason, and the list is unchanged', { timeout: 120_000 }, async (t) => {
  const w = await newWorld(t);
  const app = await w.startApp(site);
  assert.ok((await settings(app, 'chromeSyncExclude', 'fixture.test')).ok);
  for (const [raw, reason, says] of [
    ['not a site', 'invalid', /is not a site name/],
    ['FIXTURE.test', 'duplicate', /already excluded/],
    ['app.fixture.test', 'duplicate', /already excluded by “fixture\.test”/],
  ] as const) {
    const r = await settings(app, 'chromeSyncExclude', raw);
    assert.equal(r.reason, reason, raw);
    assert.match(r.message ?? '', says);
    assert.deepEqual(r.view.excludedSites, ['fixture.test']);
  }
});

test('6. no agent can change these settings: the page an agent drives in the panel has none of the app\'s bridge', { timeout: 120_000 }, async (t) => {
  const w = await newWorld(t);
  const app = await w.startApp(site);
  await app.open();
  assert.equal(await app.call('bridge', { ws: WS }), 'undefined');
  assert.equal((await view(app)).enabled, true, 'positive control: the app window has it');
});
