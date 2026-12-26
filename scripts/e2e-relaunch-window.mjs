// #1206 driver — run by scripts/e2e-relaunch-window.sh inside the contained rig (private sway, HOME, ORCHESTRA_HOME).
// The installed « app » is a script that starts the built bundle; installing a newer one swaps the script (new inode + version sidecar),
// as release.sh --install does with the AppImage. Versions are read from the RUNNING processes (`orchestra app update --json`).
import './lib/rig-supervise.mjs';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { privateRuntimeDir } from './lib/rig-runtime.mjs';

privateRuntimeDir();
const { RIG_DIR, ORCHESTRA_HOME, RELAUNCH_RIG_REPO, RELAUNCH_RIG_ARM: ARM, RELAUNCH_RIG_OLD: OLD } = process.env;
const REPO = path.resolve(RELAUNCH_RIG_REPO);
const ELECTRON = fs.realpathSync(path.join(REPO, 'node_modules/electron/dist/electron'));
const INSTALLED = path.join(RIG_DIR, 'installed/Orchestra.AppImage');
const LOGIN = 'rig@example.com';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const clause = (name, ok, detail) => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name} — ${detail}`); };
async function until(fn, what, ms = 60_000) {
  const t0 = Date.now();
  for (;;) {
    const v = await Promise.resolve().then(fn).catch(() => null);
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timeout: ${what}`);
    await sleep(250);
  }
}

/** A copy of a built app under its own version: what `app.getVersion()` answers for a process started from it. */
function appDir(version, from = REPO) {
  const dir = path.join(RIG_DIR, `app-${version}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const d of ['dist', 'dist-electron']) fs.cpSync(path.join(from, d), path.join(dir, d), { recursive: true });
  const pkg = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...pkg, version }));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  return dir;
}
function install(dir, version) {
  fs.mkdirSync(path.dirname(INSTALLED), { recursive: true });
  const tmp = `${INSTALLED}.tmp`;
  fs.writeFileSync(tmp, `#!/bin/sh\n# ${version}\nexec '${ELECTRON}' '${dir}' "$@"\n`, { mode: 0o755 });
  fs.renameSync(tmp, INSTALLED);
  const st = fs.statSync(INSTALLED);
  fs.writeFileSync(`${INSTALLED}.version`, `${version} ${st.ino} ${st.size}\n`);
}

const sway = (...args) => execFileSync('swaymsg', args, { encoding: 'utf8' });
function windows() {
  const out = [];
  const walk = (n, ws) => {
    const here = n.type === 'workspace' ? n.name : ws;
    if (n.pid) out.push({ pid: n.pid, workspace: here, focused: !!n.focused, appId: n.app_id ?? '' });
    for (const c of [...(n.nodes ?? []), ...(n.floating_nodes ?? [])]) walk(c, here);
  };
  walk(JSON.parse(sway('-t', 'get_tree')), null);
  return out;
}
const focusedWorkspace = () => JSON.parse(sway('-t', 'get_workspaces')).find((w) => w.focused)?.name;
const argvOf = (pid) => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0'); } catch { return []; } };
/** The Orchestra windows on screen (the decoy is `foot`). */
const appWindows = () => windows().filter((w) => w.appId !== 'foot');

const cli = (dir, ...args) => execFileSync(process.execPath, [path.join(dir, 'dist-electron/cli.js'), ...args], { encoding: 'utf8', env: { ...process.env, ORCHESTRA_NO_AUTOSTART: '1' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 40_000 });
const appUpdate = (dir) => JSON.parse(cli(dir, 'app', 'update', '--json'));

function phonePost(socketPath, p) {
  const token = fs.readFileSync(path.join(ORCHESTRA_HOME, 'acces-mobile/token'), 'utf8').trim();
  return new Promise((resolve, reject) => {
    const r = http.request({ socketPath, path: p, method: 'POST', headers: { 'Tailscale-User-Login': LOGIN, Authorization: `Bearer ${token}` } }, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(b || '{}') }));
    });
    r.on('error', reject);
    r.end();
  });
}
/** The Accès mobile server's socket, from the daemon's child that owns it. */
const phoneSocket = () => until(() => {
  const dirs = [path.join(process.env.XDG_RUNTIME_DIR), path.join(ORCHESTRA_HOME, 'acces-mobile')];
  for (const d of dirs) for (const f of fs.existsSync(d) ? fs.readdirSync(d, { recursive: true }) : []) if (/acces.*\.sock$|am-.*\.sock$/i.test(String(f))) return path.join(d, String(f));
  return null;
}, 'the phone server socket', 30_000);

const spawned = [];
/** The phone's own page in a headless Chromium, behind a stand-in for `tailscale serve`: ↻ then « Relancer » by touch. */
async function phonePage(sock, shot) {
  const token = fs.readFileSync(path.join(ORCHESTRA_HOME, 'acces-mobile/token'), 'utf8').trim();
  const proxy = http.createServer((q, r) => {
    const out = http.request({ socketPath: sock, path: q.url, method: q.method, headers: { ...q.headers, 'tailscale-user-login': LOGIN } }, (u) => { r.writeHead(u.statusCode, u.headers); u.pipe(r); u.on('close', () => { if (!u.complete) r.destroy(); }); });
    out.on('error', () => { r.writeHead(502); r.end(); });
    q.pipe(out);
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  const profile = path.join(RIG_DIR, 'chromium');
  spawned.push(spawn('/usr/bin/chromium-browser', ['--headless=new', '--no-first-run', '--password-store=basic', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: 'ignore' }));
  const port = await until(() => fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0], 'chromium', 30_000);
  const target = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'), 'a page', 15_000);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0;
  const waiting = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); waiting.get(m.id)?.(m); });
  const send = (method, params = {}) => new Promise((resolve) => { const id = ++seq; waiting.set(id, (m) => resolve(m.result)); ws.send(JSON.stringify({ id, method, params })); });
  const read = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true }))?.result?.value;
  const tap = async (id) => {
    const at = await until(() => read(`(() => { const e = document.getElementById('${id}'); const b = e && !e.hidden && e.getBoundingClientRect(); return b && b.width ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null; })()`), `#${id}`, 15_000);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await send('Page.navigate', { url: `http://127.0.0.1:${proxy.address().port}/#t=${token}` });
  await until(() => read(`document.getElementById('liveText')?.textContent === 'en ligne'`), 'the list live', 30_000);
  await tap('relaunchBtn');
  await tap('rlGo');
  const seen = await until(() => read(`(() => { const e = document.getElementById('relaunch'); const b = e.getBoundingClientRect(); return e.dataset.state === 'partial' ? { msg: document.getElementById('rlMsg').textContent, inside: b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight } : null; })()`), 'the warning on the phone', 120_000);
  fs.writeFileSync(shot, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  ws.close();
  proxy.closeAllConnections();
  proxy.close();
  return seen;
}

function start(dir, extra, args = []) {
  const out = fs.openSync(path.join(RIG_DIR, `${extra.ORCHESTRA_ROLE ?? 'window'}.log`), 'a');
  const env = { ...process.env, ORCHESTRA_INSTALLED_APP: INSTALLED, ...extra };
  for (const k of Object.keys(env)) if (env[k] === undefined) delete env[k];
  const p = spawn(ELECTRON, [...args, dir], { env, stdio: ['ignore', out, out] });
  spawned.push(p);
  return p;
}

/** After a relaunch: a NEW window process, and the daemon answering for both new versions. */
async function newWindow(dir, oldPid, version) {
  await until(() => !argvOf(oldPid).length, 'the old window to quit', 30_000);
  const w = await until(() => appWindows().find((x) => x.pid !== oldPid), 'a new window', 60_000);
  const state = await until(() => { const s = appUpdate(dir); return s.running?.window === version && s.running?.daemon === version ? s : null; }, `daemon and window on ${version}`, 90_000).catch(() => appUpdate(dir));
  await sleep(2500); // a late focus grab (renderer load) would have happened by now
  return { window: appWindows().find((x) => x.pid === w.pid) ?? w, state };
}

async function main() {
  const [v1, v2, v3] = ['0.0.1', '0.0.2', '0.0.3'].map((v) => appDir(v));
  install(v1, '0.0.1');
  fs.mkdirSync(ORCHESTRA_HOME, { recursive: true });
  const storeDir = path.join(ORCHESTRA_HOME, 'userData/orchestra');
  fs.mkdirSync(storeDir, { recursive: true });
  fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({ repos: [], workspaces: [], accounts: [], accesMobile: { enabled: true, allowedLogin: LOGIN } }));
  sway('--', 'focus_on_window_activation focus'); // the human's own setting: an activation request takes the focus

  start(v1, { ORCHESTRA_ROLE: 'hostd', ORCHESTRA_NO_AUTOSTART: '1' }, ['--ozone-platform=headless']);
  await until(() => appUpdate(v1).running, 'the daemon', 60_000);

  sway('--', 'workspace number 3');
  const windowDir = OLD ? appDir('0.0.0', path.resolve(OLD)) : v1;
  start(windowDir, ARM === 'no-sway' ? { SWAYSOCK: undefined } : {});
  const first = await until(() => appWindows()[0], 'the first window', 60_000);
  await until(() => appUpdate(v1).running?.window, 'the window attached', 60_000);
  sway('--', 'workspace number 1');
  spawned.push(spawn('foot', ['sleep', '600'], { stdio: 'ignore' }));
  await until(() => windows().some((w) => w.appId === 'foot' && w.focused), 'the decoy focused', 20_000);
  const before = appUpdate(v1);
  clause('start', appWindows()[0].workspace === '3' && focusedWorkspace() === '1', `window pid ${first.pid} on workspace ${appWindows()[0].workspace}, focus on ${focusedWorkspace()}; running ${JSON.stringify(before.running)}`);

  // ── the phone, window on another workspace ──
  install(v2, '0.0.2');
  const sock = await phoneSocket();
  if (OLD) {
    const shot = path.join(RIG_DIR, 'phone-window-kept.png');
    const seen = await phonePage(sock, shot);
    await until(() => appUpdate(v2).running?.daemon === '0.0.2', 'the daemon on 0.0.2', 90_000);
    const s = await until(() => { const x = appUpdate(v2); return x.running?.window ? x : null; }, 'the old window reattached', 60_000);
    clause('old-window/said', /relancé \(v0\.0\.2\)\. Mais .*v0\.0\.0/.test(seen.msg) && seen.inside, `on the phone (inside the screen ${seen.inside}): ${seen.msg} — ${shot}`);
    clause('old-window/kept', appWindows().length === 1 && appWindows()[0].pid === first.pid && s.running.window === '0.0.0', `same window pid ${appWindows()[0]?.pid}; app update: ${JSON.stringify(s.running)}`);
    install(v3, '0.0.3');
    let out = '';
    try { out = cli(v2, 'app', 'relaunch'); } catch (e) { out = `${e.stdout ?? ''}${e.stderr ?? ''}`; }
    clause('old-window/cli', /v0\.0\.0/.test(out), `orchestra app relaunch → ${out.trim().replace(/\n/g, ' | ')}`);
    return;
  }
  const reply = await phonePost(sock, '/api/relaunch');
  console.log(`[rig] phone reply: ${reply.status} ${JSON.stringify(reply.body)}`);
  clause('phone/reply', reply.status === 200 && reply.body.ok === true && !reply.body.warning, JSON.stringify(reply.body));
  const a = await newWindow(v2, first.pid, '0.0.2');
  clause('phone/both-new', a.state.running?.daemon === '0.0.2' && a.state.running?.window === '0.0.2', `app update: ${JSON.stringify(a.state.running)}`);
  clause('phone/same-workspace', a.window.workspace === '3', `new window pid ${a.window.pid} on workspace ${a.window.workspace}`);
  clause('phone/focus-kept', focusedWorkspace() === '1' && windows().find((w) => w.appId === 'foot')?.focused === true, `focused workspace ${focusedWorkspace()}, decoy focused ${windows().find((w) => w.appId === 'foot')?.focused}`);
  clause('phone/one-window', appWindows().length === 1, `${appWindows().length} Orchestra window(s)`);

  // ── the CLI, window BESIDE the focused one ──
  sway('--', `[pid=${a.window.pid}] move container to workspace number 1`);
  sway('--', '[app_id=foot] focus');
  await until(() => appWindows()[0]?.workspace === '1' && windows().find((w) => w.appId === 'foot')?.focused, 'window beside the decoy', 10_000);
  install(v3, '0.0.3');
  const out = cli(v2, 'app', 'relaunch');
  console.log(`[rig] orchestra app relaunch → ${out.trim().replace(/\n/g, ' | ')}`);
  const b = await newWindow(v3, a.window.pid, '0.0.3');
  clause('cli/both-new', b.state.running?.daemon === '0.0.3' && b.state.running?.window === '0.0.3', `app update: ${JSON.stringify(b.state.running)}`);
  clause('cli/same-workspace', b.window.workspace === '1', `new window on workspace ${b.window.workspace}`);
  clause('cli/focus-kept', windows().find((w) => w.appId === 'foot')?.focused === true && !b.window.focused, `decoy focused ${windows().find((w) => w.appId === 'foot')?.focused}, new window focused ${b.window.focused}`);

  // ── no window open: none is opened ──
  process.kill(b.window.pid, 'SIGTERM');
  await until(() => appWindows().length === 0 && appUpdate(v3).running?.window === null, 'the window closed', 30_000);
  const sock2 = await phoneSocket();
  const none = await until(() => phonePost(sock2, '/api/relaunch'), 'the phone server back', 30_000);
  await sleep(8000);
  clause('no-window', none.body.ok === true && !none.body.warning && appWindows().length === 0 && appUpdate(v3).running?.window === null, `reply ${JSON.stringify(none.body)}; ${appWindows().length} window(s); app update ${JSON.stringify(appUpdate(v3).running)}`);
}

/** Every process started from this rig's copies, the relaunched ones included: main process only, gently. */
async function stopAll() {
  const mine = fs.readdirSync('/proc').filter((p) => /^\d+$/.test(p)).map(Number)
    .filter((p) => p !== process.pid && argvOf(p).some((a) => a.startsWith(`${RIG_DIR}/app-`)) && !argvOf(p).some((a) => a.startsWith('--type=')));
  for (const p of mine) try { process.kill(p, 'SIGTERM'); } catch {}
  for (const p of spawned) try { p.kill('SIGTERM'); } catch {}
  await sleep(3000);
}

main()
  .catch((e) => { failed++; console.log(`FAIL drive — ${e.stack ?? e}`); })
  .finally(async () => {
    await stopAll();
    console.log(failed ? `RELAUNCH-WINDOW FAIL (${failed})` : 'RELAUNCH-WINDOW PASS');
    process.exit(failed ? 1 : 0);
  });
