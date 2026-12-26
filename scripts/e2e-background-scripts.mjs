// A script the agent left in the background stays visible: the BUILT app + daemon, the REAL claude CLI, the local fake Anthropic API (zero tokens).
// strip + sidebar count appear → survive a window reload → survive a daemon kill + keeper reattach (name, command and real start kept) → « Arrêter » ends the process.
// Run: pnpm run test:background-scripts, or on a built tree: E2E_RIG_BASE=$HOME/.cache/e2e-background-scripts scripts/e2e-contained-rig.sh node scripts/e2e-background-scripts.mjs "$PWD" --live-home "$HOME" [--out <dir>]
import './lib/rig-supervise.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { contain, launch, listProcsByHome, md5, sleep, waitFor } from './lib/bloc-rig.mjs';
import { startFakeApi } from './session-budget/fake-anthropic-api.mjs';

const argv = process.argv.slice(2);
const appDir = argv[0];
const ctx = contain(argv);
const out = ctx.flag('--out', path.join(ctx.RIG_DIR, 'shots'));
fs.mkdirSync(out, { recursive: true });
const NAME = 'Watch the rig counter and report every change it makes while the agent sleeps';
// no description: the CLI then sends the whole command as the task's description
const UNNAMED = `cd /tmp; cat <<'EOF' >/dev/null\n${'a long heredoc line; '.repeat(40)}\nEOF\nsleep 25; echo fg-done`;
let launched = false, foreground = false;
const api = await startFakeApi({ reply: (r) => {
  if (foreground && r.stream && r.tools) { foreground = false; return { toolUse: { name: 'Bash', input: { command: UNNAMED } } }; }
  if (launched || !r.stream || !r.tools) return undefined;
  launched = true;
  return { toolUse: { name: 'Bash', input: { command: 'i=0; while true; do i=$((i+1)); echo "tick $i rig-marker $(printf %0200d 0)"; sleep 1; done', description: NAME, run_in_background: true } } };
} });
const h = await launch(ctx, { appDir, armDir: path.join(ctx.RIG_DIR, 'arm'), tag: 'bgs', w: 1400, h: 900 });
fs.writeFileSync(path.join(h.world.stubDir, 'claude'), `#!/bin/sh\nexport ANTHROPIC_BASE_URL=${api.url} ANTHROPIC_API_KEY=sk-ant-fake-rig-key HTTPS_PROXY=${api.proxyUrl} HTTP_PROXY=${api.proxyUrl} NO_PROXY=127.0.0.1,localhost\nexec ${fs.realpathSync(path.join(ctx.LIVE_HOME, '.local/bin/claude'))} "$@"\n`, { mode: 0o755 });
let { cdp } = h; let bad = 0;
const clause = (name, ok, detail) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name} — ${detail}`); };
const hashes = new Set();
const shot = async (name) => { const b = await cdp.shot(); fs.writeFileSync(path.join(out, `${name}.png`), b); if (hashes.has(md5(b))) clause(`shot/${name}`, false, 'identical to an earlier capture'); hashes.add(md5(b)); };
const state = () => cdp.eval(`(() => { const r = document.querySelector('.av-view.active .bg-script'); const b = document.querySelector('.av-view.active .bg-scripts')?.getBoundingClientRect(); const c = document.querySelector('.av-view.active .av-composer')?.getBoundingClientRect();
  return { title: r?.querySelector('.bg-script-title')?.textContent ?? null, last: r?.querySelector('.bg-script-last')?.textContent ?? null, output: r?.querySelector('.bg-script-output')?.textContent ?? null, count: document.querySelector('.bg-scripts-count')?.textContent ?? null,
    placed: !!b && !!c && b.width > 300 && b.left >= 0 && b.right <= innerWidth && b.bottom <= c.top + 1 }; })()`);
const tasks = () => cdp.eval(`window.orchestra.agentSdkTaskList(${JSON.stringify(h.world.WS)})`);
const seen = (ms, what) => waitFor(async () => { const s = await state(); return s.title && s.last && s.count ? s : null; }, ms, what);
const ready = async () => { await waitFor(() => cdp.eval(`!!window.__orchestraSetState && !!document.querySelector('.toolbar')`), 60000, 'the window'); await cdp.eval(`window.__orchestraSetState({ activeId: ${JSON.stringify(h.world.WS)}, view: 'structured' }); 1`); };
const hostPid = () => { try { const p = JSON.parse(fs.readFileSync(path.join(h.world.ohome, 'host.lock'), 'utf8')).pid; process.kill(p, 0); return p; } catch { return null; } };
const loops = () => listProcsByHome(h.world.ohome).filter((p) => { try { return fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').includes('rig-marker'); } catch { return false; } });
try {
  const before = await state();
  await cdp.eval(`window.orchestra.agentSdkSend(${JSON.stringify(h.world.WS)}, 'surveille le compteur').then(() => 1)`, 60000);
  const s1 = await seen(90000, 'the strip');
  const t1 = (await tasks())[0];
  clause('live', before.title === null && before.count === null && s1.title === NAME && /tick \d+ rig-marker/.test(s1.last) && s1.count === '›_1' && s1.placed, JSON.stringify(s1));
  await sleep(4500);
  const later = await state();
  clause('output-moves', later.last !== s1.last, `${s1.last} -> ${later.last}`);
  // the name is never cut, whatever the output's length and the window's width
  const whole = () => cdp.eval(`(() => { const t = document.querySelector('.av-view.active .bg-script-title'), l = document.querySelector('.av-view.active .bg-script-last'), s = document.querySelector('.av-view.active .bg-script-stop'), b = document.querySelector('.av-view.active .bg-scripts').getBoundingClientRect(); const r = document.createRange(); r.selectNodeContents(t); const x = r.getBoundingClientRect(), y = t.getBoundingClientRect();
    return { fits: x.right <= y.right + 1 && x.bottom <= y.bottom + 1 && t.scrollWidth <= t.clientWidth && getComputedStyle(t).textOverflow !== 'ellipsis', lines: Math.round(y.height / parseFloat(getComputedStyle(t).lineHeight) || y.height / 17), outputCut: l.scrollWidth > l.clientWidth, stopInside: s.getBoundingClientRect().right <= b.right }; })()`);
  const wide = await whole();
  await shot('1-live');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 860, height: 800, deviceScaleFactor: 1, mobile: false }); await sleep(600);
  const narrow = await whole();
  await shot('1-narrow');
  await cdp.send('Emulation.clearDeviceMetricsOverride'); await sleep(600);
  clause('name-is-whole', wide.fits && wide.outputCut && wide.stopInside && narrow.fits && narrow.stopInside, JSON.stringify({ wide, narrow }));
  await cdp.eval(`document.querySelector('.av-view.active .bg-script-main').click()`); await sleep(400);
  const s2 = await state();
  clause('unfolds', !!s2.output?.includes('$ i=0;') && s2.output.includes('rig-marker'), `${s2.output?.length} chars`);
  const end = await cdp.eval(`(() => { const o = document.querySelector('.bg-script-output'), b = o.getBoundingClientRect(), i = o.firstElementChild.getBoundingClientRect(); return i.bottom <= b.bottom + 1; })()`);
  clause('opens-on-newest-line', end, `last line inside the box: ${end}`);
  await shot('2-open');

  await cdp.eval('location.reload()'); await sleep(1500); await ready();
  const s3 = await seen(30000, 'the strip after a window reload');
  clause('survives-window-reload', s3.title === NAME && s3.count === '›_1', JSON.stringify(s3));

  const daemon = hostPid();
  // /proc/<pid>/environ is clobbered by Chromium's title: rebuild the world's env (same containment as launch()).
  const w = h.world, env = { PATH: `${w.stubDir}:/usr/local/bin:/usr/bin:/bin`, HOME: w.fakeHome, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, XDG_CONFIG_HOME: path.join(w.fakeHome, '.config'), XDG_CACHE_HOME: path.join(w.fakeHome, '.cache'),
    DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS, ORCHESTRA_OZONE_RELAUNCHED: '1', ORCHESTRA_HOME: w.ohome, ORCHESTRA_SELF_TUNE_CMD: '/bin/true', CLAUDE_CONFIG_DIR: w.cfg, LANG: 'C.UTF-8' };
  const loopBefore = loops();
  process.kill(daemon, 'SIGKILL');
  await sleep(1500);
  const dlog = fs.openSync(path.join(out, 'hostd2.log'), 'w');
  // no systemd in the rig: start the daemon again as its unit would (the app may have done it first)
  if (!hostPid()) spawn(path.join(appDir, 'node_modules/electron/dist/electron'), [appDir, '--ozone-platform=headless'], { cwd: appDir, env: { ...env, ORCHESTRA_ROLE: 'hostd' }, stdio: ['ignore', dlog, dlog], detached: true }).unref();
  const reborn = await waitFor(() => { const p = hostPid(); return p && p !== daemon ? p : null; }, 60000, 'a new daemon');
  await sleep(3000); await ready();
  // the session reattaches lazily: opening it / the boot sweep does it
  const s4 = await seen(240000, 'the strip after a daemon restart');
  const t4 = (await tasks()).find((t) => t.id === t1.id);
  clause('survives-daemon-restart', s4.title === NAME && s4.count === '›_1' && !!t4 && Math.abs(t4.startedAt - t1.startedAt) < 3000 && loops().some((p) => loopBefore.includes(p)), `hostd ${daemon} -> ${reborn}; ${JSON.stringify(s4)}; start ${t1.startedAt} -> ${t4?.startedAt}`);
  await shot('3-after-daemon-restart');

  await cdp.eval(`document.querySelector('.av-view.active .bg-script-stop').click()`);
  await waitFor(async () => { const s = await state(); return s.title === null && s.count === null; }, 30000, 'the strip to go');
  await waitFor(() => loops().length === 0, 10000, 'the script process to die');
  clause('stop', loopBefore.length > 0, `strip + count gone, processes ${loopBefore.length} -> 0`);
  await shot('4-stopped');

  // a foreground command: absent while young, in the strip once it holds the turn, gone at its end
  foreground = true;
  await cdp.eval(`window.orchestra.agentSdkSend(${JSON.stringify(h.world.WS)}, 'lance la commande').then(() => 1)`, 60000);
  const fg = await waitFor(async () => (await tasks()).find((t) => t.status === 'running' && t.foreground), 60000, 'the foreground task');
  const young = await state();
  const held = await waitFor(async () => { const s = await state(); return s.title ? s : null; }, 20000, 'the foreground command in the strip');
  const stripHeight = await cdp.eval(`document.querySelector('.av-view.active .bg-scripts').getBoundingClientRect().height`);
  await shot('5-foreground');
  await waitFor(async () => (await state()).title === null, 40000, 'the strip to go at the command end');
  clause('foreground', young.title === null && held.title === 'L’agent attend la fin d’une commande' && held.last?.startsWith('cat <<') && stripHeight < 60 && held.count === null && held.placed, JSON.stringify({ fg, held, stripHeight }));
} catch (e) { bad++; console.log(`FAIL drive — ${e.message}\nstate ${JSON.stringify(await state().catch(() => null))} tasks ${JSON.stringify(await tasks().catch((x) => String(x)))}`); await shot('failure').catch(() => {}); console.log(fs.readFileSync(h.logFile, 'utf8').slice(-2500)); }
const left = await h.stop(); await api.stop();
console.log(`${bad ? 'RIG FAIL' : 'RIG PASS'} (${bad} bad) — processes left ${left.length}`);
process.exit(bad ? 1 : 0);
