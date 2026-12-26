// #1162 — Settings > Browser, the synchro Chrome, clicked on the BUILT app (real window, real daemon, two runs of the app) in the contained rig's own
// headless sway. Clauses are named after the ticket's criteria (C1–C5). Invented sites.
// Usage: scripts/e2e-chrome-sync-settings.sh <app-dir> [--out <dir>]
import './lib/rig-supervise.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { contain, launch, sleep, waitFor, md5 } from './lib/bloc-rig.mjs';
import { SETTINGS_GEAR, openSettingsMenu } from './lib/settings-menu.mjs';
import { ChromeStore } from './chrome-sync-rig/world.ts';

const argv = process.argv.slice(2);
const appDir = fs.realpathSync(argv[0]);
const ctx = contain(argv);
const out = ctx.flag('--out', path.join(ctx.RIG_DIR, 'shots'));
fs.mkdirSync(out, { recursive: true });

const armDir = path.join(ctx.RIG_DIR, 'arm');
// A fixture Chrome under the scratch HOME, `v10` cookies only (no keyring); `probe` lets this instance read it.
let chrome;
const boot = (reuse) => launch(ctx, {
  appDir, armDir, tag: 'cs', w: 1400, h: 900, reuse, args: ['--password-store=basic'], extraEnv: { ORCHESTRA_KEYRING: 'probe' },
  seed: (world) => {
    if (chrome) return;
    chrome = new ChromeStore(path.join(world.fakeHome, '.config', 'chromium', 'Default'), 'unused');
    chrome.write({ host: 'app.fixture.test', name: 'sid', value: 'one' });
  },
});
let h = await boot();
let bad = 0;
const clause = (name, ok, detail) => { if (!ok) bad++; console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`); };
const q = JSON.stringify;
const js = (expr) => h.cdp.eval(expr);
const shots = new Set();
const shot = async (name) => { await sleep(400); const b = await h.cdp.shot(); const f = path.join(out, `${name}.png`); fs.writeFileSync(f, b); clause(`shot/${name}`, !shots.has(md5(b)), f); shots.add(md5(b)); };
const click = async (selector) => {
  const p = await js(`(() => { const e = document.querySelector(${q(selector)}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  if (!p) throw new Error(`no element ${selector}`);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await h.cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
};
const openSettings = async () => {
  await waitFor(() => js(`!!document.querySelector('${SETTINGS_GEAR}')`), 30000, 'the settings gear');
  await click(await openSettingsMenu(h.cdp, 'browser'));
  await waitFor(() => js(`!!document.querySelector('[data-cs-enabled]')`), 15000, 'the Chrome sync section');
};
const checked = () => js(`document.querySelector('[data-cs-enabled]').checked`);
const sites = () => js(`[...document.querySelectorAll('[data-cs-site]')].map((e) => e.dataset.csSite)`);
const errorText = () => js(`document.querySelector('[data-cs-error]')?.textContent ?? null`);
const file = () => path.join(h.world.ohome, 'userData', 'orchestra', 'chrome-sync.json');
const onDisk = () => { try { return JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { return null; } };
const exclude = async (text) => {
  await click('[data-cs-site-input]');
  await js(`document.querySelector('[data-cs-site-input]').select()`);
  await h.cdp.send('Input.insertText', { text });
  await sleep(100);
  await click('[data-cs-exclude]');
  await sleep(600);
};

try {
  await openSettings();
  clause('C1 on-by-default', (await checked()) === true && onDisk() === null, `checked=${await checked()}, no settings file yet`);
  const line = () => js(`document.querySelector('[data-cs-last-success]').textContent.trim()`);
  const failure = () => js(`document.querySelector('[data-cs-failure]')?.textContent.trim() ?? null`);
  await waitFor(async () => /^Last successful sync: .*\d/.test(await line()), 30000, 'the first pass on screen');
  clause('C2 last-pass-time', (await failure()) === null, q(await line()));
  chrome.setVersion(1);
  chrome.write({ host: 'app.fixture.test', name: 'sid', value: 'two' });
  await waitFor(async () => !!(await failure()), 30000, 'the failure on screen');
  clause('C2 failure-reason', /format this version does not read/.test(await failure()) && /\d/.test(await line()), `${q(await failure())} under ${q(await line())}`);
  await shot('failed-pass');
  chrome.setVersion(24);
  chrome.write({ host: 'app.fixture.test', name: 'sid', value: 'three' });
  await waitFor(async () => (await failure()) === null, 60000, 'the failure gone');

  await exclude('https://Example.com/login');
  clause('C3 pasted-address-listed-as-its-site', q(await sites()) === q(['example.com']) && q(onDisk()?.excludedSites) === q(['example.com']), `rows ${q(await sites())}, file ${q(onDisk())}`);
  await exclude('not a site');
  clause('C5 invalid-refused-with-reason', /is not a site name/.test((await errorText()) ?? '') && (await sites()).length === 1, q(await errorText()));
  await exclude('app.example.com');
  clause('C5 covered-refused-with-reason', /already excluded by “example\.com”/.test((await errorText()) ?? '') && (await sites()).length === 1, q(await errorText()));
  await shot('refused');
  await exclude('bank.test');
  await click('[data-cs-enabled]');
  await waitFor(async () => (await checked()) === false && onDisk()?.enabled === false, 10000, 'off, on disk');
  clause('C1 turned-off', true, q(onDisk()));
  await shot('off');

  const world = h.world;
  const left = await h.stop();
  clause('rig first-run-gone', left.length === 0, `processes left: ${left.length}`);
  h = await boot(world);
  await openSettings();
  clause('C1 off-survives-restart', (await checked()) === false && q(await sites()) === q(['example.com', 'bank.test']), `checked=${await checked()}, rows ${q(await sites())}`);
  await click('[data-cs-enabled]');
  await waitFor(async () => (await checked()) === true && onDisk()?.enabled === true, 10000, 'on again');
  clause('C1 turned-on', true, q(onDisk()));
  await click('[data-cs-site="example.com"] [data-cs-remove]');
  await waitFor(async () => q(await sites()) === q(['bank.test']), 10000, 'the row gone');
  clause('C4 removed-from-the-list', q(onDisk()?.excludedSites) === q(['bank.test']), q(onDisk()));
  await shot('on-again');
} catch (err) {
  clause('rig', false, String(err?.stack ?? err));
  try { fs.writeFileSync(path.join(out, 'failure.png'), await h.cdp.shot()); } catch { /* */ }
} finally {
  const left = await h.stop();
  console.log(`processes left: ${left.length}; app log ${h.logFile}; shots ${out}`);
}
console.log(bad ? `${bad} clause(s) FAILED` : 'all clauses PASS');
process.exit(bad ? 1 : 0);
