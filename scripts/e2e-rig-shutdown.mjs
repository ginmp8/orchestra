// #1178 — the rig shutdown against a REAL Electron, in a minimal app. The old orders still give their fatal message (so the check is
// about something that can happen); the shared order does not. Core dumps are off (RLIMIT_CORE=1): a crash shows in the log + signal.
//   bash scripts/e2e-contained-rig.sh node scripts/e2e-rig-shutdown.mjs
import './lib/rig-supervise.mjs';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeApp } from './lib/rig-app.mjs';
import { privateRuntimeDir } from './lib/rig-runtime.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = path.join(ROOT, 'node_modules/electron/dist/electron');
const RIG_RUN = path.join(ROOT, 'scripts/lib/rig-run.py');
const xdg = privateRuntimeDir(); // refuses to run outside the contained rig
const dir = fs.mkdtempSync(path.join(process.env.RIG_DIR, 'shutdown-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FATAL = /GPU process isn't usable|Failed to shutdown|Fatal Wayland|Broken pipe|connection was disconnected/;

fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"rig-shutdown","main":"main.js"}');
fs.writeFileSync(path.join(dir, 'main.js'), `
const { app, BrowserWindow } = require('electron');
if (process.env.IGNORE_TERM) app.on('before-quit', (e) => { e.preventDefault(); console.log('quit refused'); });
app.on('window-all-closed', () => app.quit());
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 800, height: 600 });
  await w.loadURL('data:text/html,<canvas id=c width=800 height=600></canvas><script>const x=c.getContext("2d");let i=0;(function f(){x.fillStyle="hsl("+(i++%25360)+",50%25,50%25)";x.fillRect(0,0,800,600);requestAnimationFrame(f)})()</script>');
  console.log('READY ' + process.pid);
});
`);

let failed = 0;
const check = (name, ok, detail = '') => { if (!ok) failed += 1; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`); };

let n = 0;
/** One app on `display`; resolves once its window paints. */
async function boot(display, extra = {}) {
  const log = path.join(dir, `app-${++n}.log`);
  const fd = fs.openSync(log, 'w');
  const app = spawn('prlimit', ['--core=1:1', ELECTRON, dir, '--ozone-platform=wayland', '--password-store=basic', `--user-data-dir=${dir}/ud-${n}`], {
    env: { ...process.env, WAYLAND_DISPLAY: display, ...extra }, detached: true, stdio: ['ignore', fd, fd],
  });
  const done = new Promise((r) => app.once('exit', (code, signal) => r({ code, signal })));
  const text = () => fs.readFileSync(log, 'utf8');
  for (let i = 0; i < 200 && !text().includes('READY'); i++) await sleep(50);
  if (!text().includes('READY')) throw new Error(`the app never painted:\n${text().slice(-1500)}`);
  await sleep(700);
  return { app, done, text, exit: (ms = 8000) => Promise.race([done, sleep(ms).then(() => null)]) };
}

/** A compositor of this arm's own, inside the contained rig's private runtime dir, that the arm may stop. */
async function ownCompositor() {
  const before = new Set(fs.readdirSync(xdg));
  const sway = spawn('sway', ['-c', '/dev/null'], { env: { ...process.env, WAYLAND_DISPLAY: '', WLR_BACKENDS: 'headless', WLR_LIBINPUT_NO_DEVICES: '1', SWAYSOCK: path.join(dir, `sway-${n}.sock`) }, stdio: 'ignore', detached: true });
  for (let i = 0; i < 200; i++) {
    const sock = fs.readdirSync(xdg).find((f) => /^wayland-\d+$/.test(f) && !before.has(f));
    if (sock) { await sleep(700); return { sway, sock }; }
    await sleep(50);
  }
  throw new Error('the arm compositor never created its socket');
}

// ── the old orders still crash ────────────────────────────────────────────────────────────────────────────────────────
{ // SIGTERM to the whole group: the GPU process dies under the main one. It is a race, so up to 10 tries.
  let seen = '', tries = 0;
  for (; tries < 10 && !seen; tries++) {
    const a = await boot(process.env.WAYLAND_DISPLAY);
    process.kill(-a.app.pid, 'SIGTERM'); // the OLD order, on purpose (check-rig-electron exempts this file)
    const x = await a.exit();
    if (/GPU process isn't usable/.test(a.text())) seen = x?.signal ?? String(x?.code);
    await closeApp(a.app, { graceMs: 2000 });
  }
  check('old order, SIGTERM to the group: the fatal message still comes', !!seen, `"GPU process isn't usable" after ${tries} tr${tries > 1 ? 'ies' : 'y'}, exit ${seen}`);
}
{ // the compositor stopped before its app
  const c = await ownCompositor();
  const a = await boot(c.sock);
  c.sway.kill('SIGTERM'); // the OLD order, on purpose
  const x = await a.exit();
  const line = a.text().split('\n').find((l) => FATAL.test(l)) ?? '';
  check('old order, compositor stopped first: the fatal message still comes', !!line && x?.code !== 0, `exit ${JSON.stringify(x)} · ${line.trim().slice(-90)}`);
  await closeApp(a.app, { graceMs: 2000 });
}

// ── the shared order does not ─────────────────────────────────────────────────────────────────────────────────────────
{
  const results = [];
  for (let i = 0; i < 4; i++) {
    const a = await boot(process.env.WAYLAND_DISPLAY);
    const r = await closeApp(a.app);
    const x = await a.exit();
    results.push({ ignored: r.ignored, code: x?.code, signal: x?.signal, fatal: FATAL.test(a.text()) });
  }
  check('closeApp: four clean exits, no fatal message', results.every((r) => !r.ignored && r.code === 0 && !r.signal && !r.fatal), JSON.stringify(results));
}
{
  const a = await boot(process.env.WAYLAND_DISPLAY, { IGNORE_TERM: '1' });
  const said = [];
  const t0 = Date.now();
  const r = await closeApp(a.app, { graceMs: 1500, log: (s) => said.push(s) });
  const x = await a.exit();
  check('an app that ignores SIGTERM is SIGKILLed after the bounded wait, and the rig says so',
    r.ignored && x?.signal === 'SIGKILL' && /ignored SIGTERM/.test(said.join()) && Date.now() - t0 < 6000 && /quit refused/.test(a.text()), `${said.join()} · exit ${JSON.stringify(x)}`);
}

// ── the supervisor, however the rig ends: apps first, its own compositor last ───────────────────────────────────────────
for (const how of ['ends', 'fails', 'timeout', 'interrupt', 'killed']) {
  const out = path.join(dir, `rig-${how}`);
  fs.mkdirSync(out);
  const tail = { ends: 'exit 0', fails: 'exit 3', timeout: 'sleep 60', interrupt: 'sleep 60', killed: 'sleep 60' }[how];
  // the rig: its own compositor, an app on it, then one ending. Nothing in it closes anything.
  const script = `
    SWAYSOCK='${out}/sway.sock' WAYLAND_DISPLAY= WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 sway -c /dev/null >'${out}/sway.log' 2>&1 &
    for i in $(seq 100); do W=$(ls '${xdg}' | grep -E '^wayland-[0-9]+$' | grep -vxF "$BEFORE" | head -1); [ -n "$W" ] && break; sleep 0.1; done
    sleep 0.7
    WAYLAND_DISPLAY="$W" prlimit --core=1:1 '${ELECTRON}' '${dir}' --ozone-platform=wayland --password-store=basic --user-data-dir='${out}/ud' >'${out}/app.log' 2>&1 &
    echo $! > '${out}/app.pid'
    for i in $(seq 100); do grep -q READY '${out}/app.log' && break; sleep 0.1; done
    sleep 0.7; echo up > '${out}/up'
    ${tail}`;
  const before = fs.readdirSync(xdg).filter((f) => /^wayland-\d+$/.test(f)).join('\n');
  const rig = spawn('python3', ['-I', RIG_RUN, '--', 'bash', '-c', script], { env: { ...process.env, BEFORE: before }, stdio: ['ignore', 'ignore', fs.openSync(`${out}/rig.log`, 'w')], detached: true });
  const done = new Promise((r) => rig.once('exit', (code, signal) => r({ code, signal })));
  for (let i = 0; i < 300 && !fs.existsSync(`${out}/up`); i++) await sleep(50);
  const appPid = Number(fs.readFileSync(`${out}/app.pid`, 'utf8'));
  if (how === 'timeout') process.kill(-rig.pid, 'SIGTERM'); // what `timeout` and the CI runner do: the RIG's group, which rig-run.py shields its children from
  if (how === 'interrupt') process.kill(-rig.pid, 'SIGINT');
  if (how === 'killed') rig.kill('SIGKILL');
  await done;
  const live = () => { try { return fs.readFileSync(`/proc/${appPid}/stat`, 'utf8').split(') ')[1][0] !== 'Z'; } catch { return false; } };
  for (let i = 0; i < 300 && live(); i++) await sleep(50);
  await sleep(500);
  const appLog = fs.readFileSync(`${out}/app.log`, 'utf8');
  const crashed = /CRASHED/.test(fs.readFileSync(`${out}/rig.log`, 'utf8'));
  const left = spawnSync('pgrep', ['-f', out], { encoding: 'utf8' }).stdout.trim();
  check(`supervisor, a rig that ${how === 'timeout' ? 'times out' : how === 'interrupt' ? 'is interrupted' : how === 'killed' ? 'is killed' : how}: no live process, no crash`,
    !live() && !left && !crashed && !FATAL.test(appLog) && appLog.includes('READY'), `app alive=${live()} left=[${left.replace(/\n/g, ' ')}] fatal=${appLog.split('\n').find((l) => FATAL.test(l)) ?? 'none'}`);
}

console.log(`RESULT: ${failed ? 'FAIL' : 'PASS'} (${failed} failed)`);
process.exitCode = failed ? 1 : 0;
