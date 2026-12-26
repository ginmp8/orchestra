// #400 + #1160 (ADR 0019) — the profil principal and navigation éphémère, on the BUILT app (argv[2] = app dir) inside the contained rig's own headless sway.
//
// One scratch world (ORCHESTRA_HOME / HOME / CLAUDE_CONFIG_DIR, THREE seeded workspaces, pinned scratch account, stub `claude`), the shared
// fixture site (/signin sets a persistent `sid`, /whoami echoes it). The world is a PRE-UPDATE one: three profils navigateur with sign-ins written
// into their partitions before the first boot, one workspace with no record, one attached to a younger profile.
//           update    the oldest profile is adopted as "Principal" (same id, sign-in works), workspaces carry it with nothing recorded, a 2nd start
//                     changes nothing; the same with ONE profile and with NONE (own worlds)
//           settings  Settings > Browser names the profil principal (no rename / delete), navigation éphémère and the unencrypted-storage warning
//           attach    URL bar: Principal | Ephemeral; éphémère rebuilds ALL tabs in place (same ids/URLs, no leaked view, painted), signed out;
//                     one shared jar across tabs and workspaces; an old ephemeral sign-in never resurfaces
//           cli       (#1187) an agent does each window action by command, for its own and another workspace: profiles, synchro Chrome, panel, tabs, design
//                     mode, a Bloc link, preferences; the open window shows each change; journaled; with no app the records are served, the rest refused
//           restore   GRACEFUL quit then boot: éphémère chosen survives and is signed out, the others come back signed in; then a sign-in seconds
//                     before SIGKILL survives
//           delete    delete an unused older profile: record forgotten, cookie DB emptied on disk, the principal untouched
//           flush     (own boots) the same as the SIGKILL case with a 9 s margin — the timing arm run 10x unmutated
//           session   (own boots) a SESSION-cookie sign-in (no expiry): promoted to 30 days in the profile, survives a restart; éphémère does not
//           cdp       (own boot) the REAL `orchestra browser` CLI (host-resolved agent identity) on the principal SHARED by two workspaces: `cookies clear`
//                     and a cookie write on another site are REFUSED, the page's own cookie write works, an EPHEMERAL workspace may clear its own jar
// Every clause prints PASS/FAIL with the value that proves it; ctl/* clauses are controls (identity, scratch containment, own sway, instrument).
// Mutant BUILDS that must redden each arm: scripts/e2e-browser-profiles-mutants.mjs.
//
// Usage (via scripts/e2e-browser-profiles.sh): <app-dir> --live-home <real $HOME> [--out dir] [--label name] [--arms update,settings,attach,cli,restore,delete,flush,session,logout,rebuild,cdp]
import './lib/rig-supervise.mjs';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { privateRuntimeDir } from './lib/rig-runtime.mjs';
import { closeApp } from './lib/rig-app.mjs';
import { openSettingsMenu } from './lib/settings-menu.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const APP_DIR = argv[0] && !argv[0].startsWith('--') ? fs.realpathSync(argv[0]) : null;
const LIVE_HOME = flag('--live-home', null);
const LABEL = flag('--label', APP_DIR ? path.basename(APP_DIR) : 'app');
const ARMS = new Set(flag('--arms', 'update,settings,attach,cli,restore,delete,flush,session,logout,rebuild,cdp').split(','));

const refuse = (m) => { console.log(`REFUSED: ${m}`); process.exit(3); };
if (!APP_DIR) refuse('no <app-dir>');
if (!LIVE_HOME) refuse('--live-home missing');
const RIG_DIR = process.env.RIG_DIR;
const RIG_WAYLAND = process.env.RIG_WAYLAND;
if (!RIG_DIR || !RIG_WAYLAND) refuse('RIG_DIR / RIG_WAYLAND unset — run via scripts/e2e-browser-profiles.sh (the contained rig)');
if (process.env.DISPLAY) refuse(`X11 DISPLAY=${process.env.DISPLAY} is set — Electron would reach the human's screen`);
if (process.env.WAYLAND_DISPLAY !== RIG_WAYLAND || RIG_WAYLAND === 'wayland-1') refuse(`WAYLAND_DISPLAY=${process.env.WAYLAND_DISPLAY} != marker-verified ${RIG_WAYLAND}`);
// the contained rig's PRIVATE runtime dir (incident Q2): a named refusal unless this really runs inside it — never the human's /run/user/<uid>
let XDG;
try { XDG = privateRuntimeDir(); } catch (e) { refuse(String(e.message ?? e)); }
const OUT = flag('--out', null) || path.join(RIG_DIR, 'shots');

// ── scratch containment: a live dir is never handed to the app ───────────────────────────────────
const RIG_BASE = fs.realpathSync(path.dirname(RIG_DIR));
const liveReal = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const LIVE_DIRS = [...fs.readdirSync(LIVE_HOME).filter((n) => n === '.claude' || n.startsWith('.claude-')).map((n) => path.join(LIVE_HOME, n)),
  path.join(LIVE_HOME, '.orchestra'), path.join(LIVE_HOME, '.config')].map(liveReal);
function checkScratch(p) {
  const r = liveReal(p);
  for (const l of LIVE_DIRS) if (r === l || r.startsWith(l + path.sep) || l.startsWith(r + path.sep)) return { ok: false, clause: 'live-dir' };
  if (!(r === RIG_BASE || r.startsWith(RIG_BASE + path.sep))) return { ok: false, clause: 'outside-rig-base' };
  return { ok: true, clause: 'scratch' };
}
const mustBeScratch = (what, p) => { const r = checkScratch(p); if (!r.ok) refuse(`${what}=${p} [${r.clause}]`); };
{
  const a = checkScratch(path.join(LIVE_HOME, '.claude')), b = checkScratch('/var/empty/not-in-the-rig'), c = checkScratch(path.join(RIG_DIR, 'x'));
  if (a.clause !== 'live-dir' || b.clause !== 'outside-rig-base' || !c.ok) refuse(`scratch guard self-test failed: ${JSON.stringify({ a, b, c })}`);
  console.log(`[guard] self-test: live ~/.claude -> ${a.clause} · outside path -> ${b.clause} · rig path -> ${c.clause}`);
}

// ── helpers ───────────────────────────────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');
async function waitFor(fn, ms, what, step = 150) {
  const t0 = Date.now(); let last;
  while (Date.now() - t0 < ms) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(step); }
  throw new Error(`timeout ${ms}ms waiting for ${what}${last instanceof Error ? `: ${last.message}` : ''}`);
}
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
const sh = (cmd, args, opt = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opt });
const git = (cwd, args, home) => sh('git', ['-c', 'user.name=rig', '-c', 'user.email=rig@example.invalid', ...args], { cwd, env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' } });

function decodePng(buf) {
  let pos = 8; const idat = []; let w, h, bd, ct, il;
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8), data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); bd = data[8]; ct = data[9]; il = data[12]; }
    else if (type === 'IDAT') idat.push(data); else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (bd !== 8 || il !== 0 || (ct !== 6 && ct !== 2)) throw new Error(`unsupported PNG bd=${bd} ct=${ct} il=${il}`);
  const ch = ct === 6 ? 4 : 3, stride = w * ch, raw = zlib.inflateSync(Buffer.concat(idat)), out = Buffer.alloc(stride * h);
  let prev = Buffer.alloc(stride), i = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[i++], line = Buffer.from(raw.subarray(i, i + stride)); i += stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? line[x - ch] : 0, b = prev[x], c = x >= ch ? prev[x - ch] : 0;
      let add = 0;
      if (f === 1) add = a; else if (f === 2) add = b; else if (f === 3) add = (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      line[x] = (line[x] + add) & 255;
    }
    line.copy(out, y * stride); prev = line;
  }
  return { w, h, ch, data: out };
}
function blockColor(I, cx, cy, r = 6) {
  let R = 0, G = 0, B = 0, n = 0;
  for (let y = Math.max(0, cy - r); y <= Math.min(I.h - 1, cy + r); y++) for (let x = Math.max(0, cx - r); x <= Math.min(I.w - 1, cx + r); x++) { const o = (y * I.w + x) * I.ch; R += I.data[o]; G += I.data[o + 1]; B += I.data[o + 2]; n++; }
  return [Math.round(R / n), Math.round(G / n), Math.round(B / n)];
}
const near = (a, b, tol = 10) => Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;
const hex = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); ws.onmessage = (ev) => { const m = JSON.parse(ev.data); const p = m.id && this.pending.get(m.id); if (p) { this.pending.delete(m.id); m.error ? p.rej(new Error(`${m.error.message}`)) : p.res(m.result); } }; }
  static async connect(url) { const ws = new WebSocket(url); await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('ws error')); }); return new Cdp(ws); }
  send(method, params = {}, ms = 20000) {
    const id = ++this.id;
    return new Promise((res, rej) => { const t = setTimeout(() => { this.pending.delete(id); rej(new Error(`CDP ${method} timed out after ${ms}ms`)); }, ms); this.pending.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expr) { const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(`eval threw: ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ''}`); return r.result.value; }
  async click(x, y) { for (const [type, extra] of [['mouseMoved', {}], ['mousePressed', { button: 'left', clickCount: 1 }], ['mouseReleased', { button: 'left', clickCount: 1 }]]) { await this.send('Input.dispatchMouseEvent', { type, x, y, ...extra }); await sleep(60); } }
  async key(key, code, vk) { await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, text: key === 'Enter' ? '\r' : undefined }); await sleep(30); await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk }); }
  async shot() { const r = await this.send('Page.captureScreenshot', { format: 'png' }, 25000); return Buffer.from(r.data, 'base64'); }
  close() { try { this.ws.close(); } catch {} }
}

// ── results ───────────────────────────────────────────────────────────────────────────────────────
const results = []; const shots = [];
const safe = (f) => { try { return !!f(); } catch { return false; } };
const softWait = async (fn, ms, what) => { try { await waitFor(fn, ms, what); return true; } catch { console.log(`  (soft wait timed out: ${what})`); return false; } };
function clause(arm, name, ok, detail) { results.push({ arm, clause: name, ok: !!ok, detail }); console.log(`  ${ok ? 'PASS' : 'FAIL'}  [${arm}] ${name} — ${detail}`); }
fs.mkdirSync(OUT, { recursive: true });
function saveShot(name, buf) { const f = path.join(OUT, `${LABEL}-${name}`); fs.writeFileSync(f, buf); shots.push({ file: f, md5: md5(buf) }); return f; }
function grim(name) {
  const f = path.join(OUT, `${LABEL}-${name}`);
  sh('grim', ['-o', 'HEADLESS-1', f], { env: { PATH: '/usr/bin:/bin', XDG_RUNTIME_DIR: XDG, WAYLAND_DISPLAY: RIG_WAYLAND } });
  const buf = fs.readFileSync(f); shots.push({ file: f, md5: md5(buf) }); return decodePng(buf);
}

// ── fixture site: the shared one (#395) — /signin sets a persistent `sid`, /whoami echoes it ───────────────
const SITE_DIR = path.join(repoRoot, 'scripts/fixtures/browser-site');
let siteProc = null;
async function startSite() {
  siteProc = spawn('node', [path.join(SITE_DIR, 'server.mjs'), '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('fixture site did not print LISTENING')), 10000); siteProc.stdout.on('data', (d) => { const m = /LISTENING (\d+)/.exec(String(d)); if (m) { clearTimeout(t); res(+m[1]); } }); });
}

// ── world: a real git repo + THREE registered worktrees, the PINNED scratch account, a stub `claude` ────────
// PRE-UPDATE profiles (#1160): the oldest is deliberately not listed first.
const MAIN_ID = 'bp-aaaaaaaaaaaa', OTHER_ID = 'bp-bbbbbbbbbbbb', DOOMED_ID = 'bp-cccccccccccc';
const PROFILES = [{ id: OTHER_ID, name: 'Other', createdAt: 2000 }, { id: MAIN_ID, name: 'Staging', createdAt: 1000 }, { id: DOOMED_ID, name: 'Doomed', createdAt: 3000 }];
/** `records` = the pre-update `browserProfileId` of workspaces 1..3 (undefined = none). */
function seedWorld(armDir, { profiles = PROFILES, records = [undefined, OTHER_ID, DOOMED_ID] } = {}) {
  const fakeHome = path.join(armDir, 'home'), ohome = path.join(armDir, 'oh'), cfg = path.join(armDir, 'claude-config');
  const repoDir = path.join(armDir, 'repo');
  for (const d of [fakeHome, ohome, cfg, repoDir, path.join(armDir, 'wt')]) fs.mkdirSync(d, { recursive: true });
  for (const [k, v] of Object.entries({ HOME: fakeHome, ORCHESTRA_HOME: ohome, CLAUDE_CONFIG_DIR: cfg, repo: repoDir })) mustBeScratch(k, v);
  git(repoDir, ['init', '-q', '-b', 'main'], fakeHome);
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# bp400 seed repo\n');
  git(repoDir, ['add', '.'], fakeHome); git(repoDir, ['commit', '-q', '-m', 'seed'], fakeHome);
  const account = { id: 'rig-bp400', label: 'rig (scratch config dir)', configDir: cfg };
  mustBeScratch('account.configDir', account.configDir);
  const wss = [1, 2, 3].map((n) => {
    const wt = path.join(armDir, 'wt', `bp400-${n}`); mustBeScratch(`wt${n}`, wt);
    git(repoDir, ['worktree', 'add', '-q', '-b', `e2e/bp400-${n}`, wt], fakeHome);
    return { id: `ws-bp400-${n}`, name: `bp400-${n}`, repoPath: repoDir, worktreePath: wt, branch: `e2e/bp400-${n}`, baseBranch: 'main', createdAt: Date.now() + n, status: 'idle', agent: 'claude', accountId: account.id, ...(records[n - 1] ? { browserProfileId: records[n - 1] } : {}) };
  });
  // the host vouches for a CLI only through this registry (ADR 0008): the HASH of each workspace's key, 0600 — what a fresh keeper spawn writes
  const keys = Object.fromEntries(wss.map((w) => [w.id, crypto.randomBytes(24).toString('hex')]));
  fs.writeFileSync(path.join(ohome, 'session-keys.json'), JSON.stringify({ version: 1, sessions: Object.fromEntries(Object.entries(keys).map(([id, k]) => [id, { hash: crypto.createHash('sha256').update(k).digest('hex'), issuedAt: Date.now() }])) }), { mode: 0o600 });
  const dir = path.join(ohome, 'userData', 'orchestra'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify({ repos: [{ path: repoDir, name: 'bp400-repo', defaultBranch: 'main', accountId: account.id }], workspaces: wss, accounts: [account], ...(profiles.length ? { browserProfiles: profiles } : {}) }, null, 2));
  const stubDir = path.join(armDir, 'stub-bin'); fs.mkdirSync(stubDir, { recursive: true });
  fs.writeFileSync(path.join(stubDir, 'claude'), '#!/bin/sh\necho BP400-STUB-CLAUDE "$@"\nsleep 3600\n', { mode: 0o755 });
  return { fakeHome, ohome, cfg, account, ws1: wss[0], ws2: wss[1], ws3: wss[2], keys, stubDir, storeFile: path.join(dir, 'store.json'), partitions: path.join(ohome, 'userData', 'Partitions') };
}
const readStore = (w) => JSON.parse(fs.readFileSync(w.storeFile, 'utf8'));
const wsRec = (w, id) => readStore(w).workspaces.find((x) => x.id === id);
const profilesOnDisk = (w) => readStore(w).browserProfiles ?? [];
const partDirs = (w) => (fs.existsSync(w.partitions) ? fs.readdirSync(w.partitions) : []);
/** Cookie rows of a profile's persistent partition, read from a COPY of its cookie DB (Chromium keeps the live one locked). */
function cookieRows(w, profileId) {
  const base = path.join(w.partitions, `orchestra-profile-${profileId}`);
  const cand = ['Network/Cookies', 'Cookies'].map((p) => path.join(base, p)).find((p) => fs.existsSync(p));
  if (!cand) return null;
  const tmp = fs.mkdtempSync(path.join(RIG_DIR, 'cookies-'));
  for (const suffix of ['', '-journal', '-wal', '-shm']) { try { fs.copyFileSync(cand + suffix, path.join(tmp, 'Cookies' + suffix)); } catch {} }
  const py = 'import sqlite3,sys,json\nc=sqlite3.connect("file:"+sys.argv[1]+"?mode=ro",uri=True,timeout=3)\nprint(json.dumps(c.execute("select host_key,name,is_persistent,expires_utc,value,length(encrypted_value) from cookies").fetchall()))\n';
  try { return JSON.parse(sh('python3', ['-I', '-c', py, path.join(tmp, 'Cookies')]).trim()); } catch (e) { return { error: String(e.message ?? e).slice(0, 200) }; }
}

function procsByHome(home) {
  // identity = this world's ORCHESTRA_HOME in the environ (keeper, stub claude, app) OR its --user-data-dir on the command line
  // (Electron gpu/utility helpers re-exec with a clean environ and outlive a SIGKILLed app — 24 orphans measured on this rig's first runs).
  const out = [];
  for (const p of fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n))) {
    try {
      const env = fs.readFileSync(`/proc/${p}/environ`, 'utf8').split('\0');
      if (env.includes(`ORCHESTRA_HOME=${home}`)) { out.push(+p); continue; }
    } catch {}
    try { if (fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').includes(`--user-data-dir=${path.join(home, 'userData')}`)) out.push(+p); } catch {}
  }
  return out.filter((p) => p !== process.pid);
}
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// ── the pre-update sign-ins: a bare Electron writes `sid` into a profile partition BEFORE the built app ever boots ──
function seedSignIns(world, url, byProfile) {
  const script = path.join(RIG_DIR, 'seed-cookies.js');
  fs.writeFileSync(script, `const { app, session } = require('electron');
app.setPath('userData', process.env.SEED_USERDATA);
app.whenReady().then(async () => {
  for (const [id, value] of Object.entries(JSON.parse(process.env.SEED_COOKIES))) {
    const s = session.fromPartition('persist:orchestra-profile-' + id);
    await s.cookies.set({ url: process.env.SEED_URL, name: 'sid', value, expirationDate: Math.floor(Date.now() / 1000) + 86400 });
    await s.cookies.flushStore();
    s.flushStorageData();
  }
  app.quit();
});
`);
  const env = { PATH: '/usr/bin:/bin', HOME: world.fakeHome, XDG_RUNTIME_DIR: XDG, XDG_CONFIG_HOME: path.join(world.fakeHome, '.config'), XDG_CACHE_HOME: path.join(world.fakeHome, '.cache'),
    WAYLAND_DISPLAY: RIG_WAYLAND, LANG: 'C.UTF-8', SEED_USERDATA: path.join(world.ohome, 'userData'), SEED_URL: url, SEED_COOKIES: JSON.stringify(byProfile),
    ...(process.env.DBUS_SESSION_BUS_ADDRESS ? { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS } : {}) };
  sh(path.join(APP_DIR, 'node_modules/electron/dist/electron'), [script, '--ozone-platform=wayland', '--password-store=basic'], { env, timeout: 60000 });
}
const sidOf = () => crypto.randomBytes(8).toString('hex');

// ── one boot of the app on the world ─────────────────────────────────────────────────────────────
const VIEWPORT = { w: 1500, h: 950 };
async function boot(world, bootName, { inspect = true, trace = false } = {}) {
  sh('swaymsg', ['output', 'HEADLESS-1', 'resolution', `${VIEWPORT.w}x${VIEWPORT.h}`]);
  sh('swaymsg', ['default_border', 'none']);
  const port = await freePort();
  const inspectPort = inspect ? await freePort() : 0;
  const env = { PATH: `${world.stubDir}:/usr/local/bin:/usr/bin:/bin`, HOME: world.fakeHome, XDG_RUNTIME_DIR: XDG, XDG_CONFIG_HOME: path.join(world.fakeHome, '.config'), XDG_CACHE_HOME: path.join(world.fakeHome, '.cache'),
    WAYLAND_DISPLAY: RIG_WAYLAND, SWAYSOCK: process.env.SWAYSOCK, XDG_SESSION_TYPE: 'wayland', ORCHESTRA_OZONE: 'wayland', ORCHESTRA_OZONE_RELAUNCHED: '1',
    ORCHESTRA_HOME: world.ohome, ORCHESTRA_DEBUG_PORT: String(port), ORCHESTRA_SELF_TUNE_CMD: '/bin/true', CLAUDE_CONFIG_DIR: world.cfg, LANG: 'C.UTF-8',
    // the contained rig pins this to a path that must never exist (private runtime world, incident Q2) — pass it through, never invent one
    ...(process.env.DBUS_SESSION_BUS_ADDRESS ? { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS } : {}),
    // every CDP request the proxy forwards lands in <ORCHESTRA_HOME>/logs/orchestra.log: the oracle for WHICH debugger method a CLI command used
    ...(trace ? { ORCHESTRA_CDP_TRACE: '1' } : {}) };
  for (const k of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'ORCHESTRA_HOME', 'CLAUDE_CONFIG_DIR']) mustBeScratch(`env.${k}`, env[k]);
  if ('DISPLAY' in env || env.WAYLAND_DISPLAY !== RIG_WAYLAND) refuse('child env would reach the human display');
  const logFile = path.join(RIG_DIR, `app-${bootName}.log`);
  const fd = fs.openSync(logFile, 'w');
  // --password-store=basic is an EXPLICIT switch (#389 leaves it alone): a scratch app never binds to the human's login keyring (G10b)
  const args = [...(inspect ? [`--inspect=127.0.0.1:${inspectPort}`] : []), APP_DIR, '--ozone-platform=wayland', '--password-store=basic'];
  const app = spawn(path.join(APP_DIR, 'node_modules/electron/dist/electron'), args, { cwd: APP_DIR, env, stdio: ['ignore', fd, fd], detached: true });
  console.log(`  [${bootName}] app pid ${app.pid} port ${port}${inspect ? ` inspector ${inspectPort}` : ''} log ${logFile}`);
  const target = await waitFor(async () => { const r = await fetch(`http://127.0.0.1:${port}/json`); return (await r.json()).find((x) => x.type === 'page' && x.url.includes('dist/index.html')) || null; }, 60000, 'the app page target');
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await waitFor(() => cdp.eval('!!document.querySelector(".toolbar")'), 60000, 'the toolbar (an ACTIVE workspace)');
  const b = { app, port, inspectPort, cdp, target, bootName, world };
  await selectWorkspace(b, 'e2e/bp400-1');
  clause(bootName, 'ctl/app-identity-path', target.url.includes(APP_DIR) && !target.url.includes('app.asar'), `target url ${target.url} ⊇ ${APP_DIR}`);
  // What the DRIVER handed the app (Chromium rewrites the main process's environ once DBUS_SESSION_BUS_ADDRESS is set — /proc/<pid>/environ goes blind)
  clause(bootName, 'ctl/scratch-env', env.ORCHESTRA_HOME === world.ohome && env.CLAUDE_CONFIG_DIR === world.cfg && env.HOME === world.fakeHome && !('DISPLAY' in env) && env.WAYLAND_DISPLAY === RIG_WAYLAND && env.XDG_RUNTIME_DIR === XDG && env.XDG_RUNTIME_DIR === `${RIG_DIR}/xdg`,
    `handed env: ORCHESTRA_HOME=${env.ORCHESTRA_HOME} CLAUDE_CONFIG_DIR=${env.CLAUDE_CONFIG_DIR} WAYLAND_DISPLAY=${env.WAYLAND_DISPLAY} XDG_RUNTIME_DIR=${env.XDG_RUNTIME_DIR} DBUS_SESSION_BUS_ADDRESS=${env.DBUS_SESSION_BUS_ADDRESS ?? '<unset>'} DISPLAY=${'DISPLAY' in env ? env.DISPLAY : '<unset>'}`);
  // the explicit basic backend = never the human's Secret Service (G10b / incident Q2). Asked of the MAIN process through its inspector: Chromium rewrites
  // the main process's environ AND its /proc cmdline, so neither can be read back (measured: the flag is absent from both while the switch is honoured).
  let kr = null;
  try { kr = JSON.parse(await inMain(b, `(() => { const { app, safeStorage } = require('electron'); return JSON.stringify({ sw: app.commandLine.getSwitchValue('password-store'), backend: safeStorage.getSelectedStorageBackend() }); })()`)); } catch (e) { kr = { error: String(e.message ?? e).slice(0, 160) }; }
  clause(bootName, 'ctl/app-not-bound-to-a-keyring', kr?.sw === 'basic' && kr?.backend === 'basic_text', `main process: --password-store switch = ${JSON.stringify(kr?.sw)}, safeStorage backend = ${JSON.stringify(kr?.backend)} (want basic / basic_text: no Secret Service)${kr?.error ? ' ' + kr.error : ''}`);
  clause(bootName, 'ctl/app-in-my-sway', new RegExp(`"pid":\\s*${app.pid}\\b`).test(sh('swaymsg', ['-t', 'get_tree'])), `app pid ${app.pid} present in my sway's get_tree`);
  return b;
}
async function teardown(b, how) {
  b.cdp?.close();
  if (how === 'graceful') {
    try {
      const v = await (await fetch(`http://127.0.0.1:${b.port}/json/version`)).json();
      const bc = await Cdp.connect(v.webSocketDebuggerUrl);
      bc.send('Browser.close').catch(() => {});
      await waitFor(() => !pidAlive(b.app.pid), 30000, 'graceful exit of the app main process');
      bc.close();
    } catch (e) { console.log(`  [${b.bootName}] graceful quit did not complete: ${e.message}`); }
  } else if (how === 'kill9') {
    try { process.kill(-b.app.pid, 'SIGKILL'); } catch {}
    await waitFor(() => !pidAlive(b.app.pid), 15000, 'SIGKILLed app to be gone');
  }
  await closeApp(b.app);
  for (const p of procsByHome(b.world.ohome)) { try { process.kill(p, 'SIGKILL'); } catch {} }
  await sleep(500);
  const left = procsByHome(b.world.ohome);
  clause(b.bootName, 'rig/teardown-no-survivors', left.length === 0, `processes still carrying ${b.world.ohome}: ${left.length ? left.join(',') : 'none'}`);
}

// ── in-page drivers (all clicks are TRUSTED CDP input) ───────────────────────────────────────────
const TABS_JS = `[...document.querySelectorAll('.browser-tab')].map((e) => ({ id: e.dataset.tabId, label: e.querySelector('.browser-tab-label')?.textContent ?? '', active: e.getAttribute('aria-selected') === 'true', openedBy: e.dataset.openedBy, tip: e.title }))`;
const tabs = (b) => b.cdp.eval(TABS_JS);
const urlBar = (b) => b.cdp.eval(`document.querySelector('.browser-url-input')?.value ?? null`);
const rectOf = (b, sel, nth = 0) => b.cdp.eval(`(() => { const e = document.querySelectorAll(${JSON.stringify(sel)})[${nth}]; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, left: r.left, top: r.top, width: r.width, height: r.height }; })()`);
async function clickSel(b, sel, nth = 0) {
  const r = await rectOf(b, sel, nth);
  if (!r) throw new Error(`no element for ${sel}[${nth}]`);
  await b.cdp.click(r.x, r.y);
  return r;
}
async function typeInto(b, sel, text, { clear = true } = {}) {
  await clickSel(b, sel);
  if (clear) await b.cdp.eval(`document.querySelector(${JSON.stringify(sel)}).select()`);
  await b.cdp.send('Input.insertText', { text });
  await sleep(80);
}
const typeUrl = async (b, url) => { await typeInto(b, '.browser-url-input', url); await b.cdp.key('Enter', 'Enter', 13); };
async function viewTargets(b) {
  const list = await (await fetch(`http://127.0.0.1:${b.port}/json`)).json();
  return list.filter((x) => x.type === 'page' && !x.url.includes('dist/index.html'));
}
async function openBrowserPane(b) {
  const sel = 'button.pane-toggle[aria-label="Show browser pane"]';
  if (!(await b.cdp.eval(`!!document.querySelector('.browser-tabs')`))) {
    await waitFor(() => b.cdp.eval(`!!document.querySelector(${JSON.stringify(sel)})`), 30000, 'the browser pane toggle');
    await clickSel(b, sel);
  }
  await waitFor(() => b.cdp.eval(`!!document.querySelector('.browser-tabs') && document.querySelectorAll('.browser-tab').length > 0`), 30000, 'the tab strip');
  await waitFor(() => b.cdp.eval(`(() => { const h = document.querySelector('.browser-holder'); if (!h) return false; const r = h.getBoundingClientRect(); return r.width > 100 && r.height > 100; })()`), 15000, 'the browser holder to be laid out');
  await sleep(500);
}
async function holderColor(b, name, want, ms = 6000) {
  const r = await rectOf(b, '.browser-holder');
  if (!r) throw new Error('no .browser-holder');
  const t0 = Date.now(); let c, img, tries = 0;
  do { img = grim(`${name}.png`); tries++; c = blockColor(img, Math.round(r.x), Math.round(r.y)); if (!want || near(c, want)) break; await sleep(350); } while (Date.now() - t0 < ms);
  return { color: c, tries, rect: r };
}
async function selectWorkspace(b, branch) {
  const idx = await b.cdp.eval(`[...document.querySelectorAll('.ws-item')].findIndex((e) => e.textContent.includes(${JSON.stringify(branch)}))`);
  if (idx < 0) throw new Error(`no sidebar row for ${branch}`);
  await clickSel(b, '.ws-item', idx);
  await waitFor(() => b.cdp.eval(`[...document.querySelectorAll('.ws-item.active')].some((e) => e.textContent.includes(${JSON.stringify(branch)}))`), 15000, `${branch} to be the active workspace`);
  await sleep(500);
}
const chip = (b) => b.cdp.eval(`(() => { const e = document.querySelector('[data-browser-profile-chip]'); return e ? { id: e.dataset.profileId, label: e.textContent.trim() } : null; })()`);
/** Pick a profile ('' = ephemeral) in the URL-bar bar and wait for the chip to follow. */
async function chooseProfile(b, id) {
  if (!(await b.cdp.eval(`!!document.querySelector('[data-browser-profile-bar]')`))) await clickSel(b, '[data-browser-profile-chip]');
  await waitFor(() => b.cdp.eval(`!!document.querySelector('[data-browser-profile-bar]')`), 10000, 'the profile bar');
  await clickSel(b, `[data-profile-choice="${id}"]`);
  await waitFor(() => b.cdp.eval(`!document.querySelector('[data-browser-profile-bar]')`), 20000, 'the profile bar to close'); // else the next pick races the close
  await waitFor(async () => (await chip(b))?.id === id, 20000, `the chip to show profile '${id}'`);
  await sleep(1200); // tabs rebuilt + reloaded
}
/** What the cookie jar of the tab showing `urlPart` holds, asked FROM that tab's page (same-origin /whoami → anon | <sid>). */
async function jarOf(b, urlPart) {
  const t = (await viewTargets(b)).find((x) => x.url.includes(urlPart));
  if (!t) return `<no tab target for ${urlPart}>`;
  const c = await Cdp.connect(t.webSocketDebuggerUrl);
  try { return await c.eval(`fetch('/whoami', { cache: 'no-store' }).then((r) => r.text())`); } catch (e) { return `<error ${String(e.message).slice(0, 80)}>`; } finally { c.close(); }
}
async function pageText(b, urlPart) {
  const t = (await viewTargets(b)).find((x) => x.url.includes(urlPart));
  if (!t) return null;
  const c = await Cdp.connect(t.webSocketDebuggerUrl);
  try { return await c.eval(`document.body ? document.body.innerText : ''`); } finally { c.close(); }
}
/** Run `expr` inside the page of the tab showing `urlPart` (awaits promises). */
async function evalIn(b, urlPart, expr) {
  const t = (await viewTargets(b)).find((x) => x.url.includes(urlPart));
  if (!t) return `<no tab target for ${urlPart}>`;
  const c = await Cdp.connect(t.webSocketDebuggerUrl);
  try { return await c.eval(expr); } catch (e) { return `<error ${String(e.message).slice(0, 80)}>`; } finally { c.close(); }
}
/** `expires` of the page's `sid` cookie in ms (null = a SESSION cookie), straight from the page's CookieStore. */
const sidExpiry = (b, urlPart) => evalIn(b, urlPart, `cookieStore.get('sid').then((c) => (c ? (c.expires ?? null) : 'absent'))`);
/** The REAL bundled CLI as an agent's Bash tool would run it: `env -i` allowlist, the workspace's host-vouched session key, `orchestra <args>`. */
function cliAs(world, wsRec, args, timeout = 90000) {
  const tmp = path.join(world.fakeHome, 'agent-tmp', wsRec.name); fs.mkdirSync(tmp, { recursive: true });
  const r = spawnSync(process.execPath, [path.join(APP_DIR, 'dist-electron', 'cli.js'), ...args], { encoding: 'utf8', timeout, cwd: world.fakeHome,
    env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: world.fakeHome, ORCHESTRA_HOME: world.ohome, ORCHESTRA_WS_ID: wsRec.id, ORCHESTRA_SESSION_KEY: world.keys[wsRec.id], ORCHESTRA_AGENT_TMPDIR: tmp, LANG: 'C.UTF-8' } });
  return { code: r.status ?? (r.signal ? 137 : 1), out: ((r.stdout ?? '') + (r.stderr ?? '')).trim() };
}
const browserCli = (world, wsRec, args, timeout) => cliAs(world, wsRec, ['browser', ...args], timeout);
const appLog = (world) => { try { return fs.readFileSync(path.join(world.ohome, 'logs', 'orchestra.log'), 'utf8'); } catch { return ''; } };
/** CDP methods the proxy sent to the DEBUGGER since `mark` (an offset into the app log). */
const debuggerMethodsSince = (world, mark) => [...appLog(world).slice(mark).matchAll(/proxy->debugger (\{.*)/g)].map((m) => /"method":"([^"]+)"/.exec(m[1])?.[1]).filter(Boolean);
async function openSettings(b) {
  await clickSel(b, await openSettingsMenu(b.cdp, 'browser'));
  await waitFor(() => b.cdp.eval(`!!document.querySelector('[data-bp-settings]')`), 10000, 'Settings > Browser');
  await waitFor(() => b.cdp.eval(`!!document.querySelector('[data-bp-empty], .bp-list')`), 10000, 'the profile list to load');
  await sleep(300);
}
const closeSettings = async (b) => { await b.cdp.click(...(await (async () => { const r = await rectOf(b, '[data-bp-settings] .modal-actions button'); return [r.x, r.y]; })())); await waitFor(() => b.cdp.eval(`!document.querySelector('[data-bp-settings]')`), 10000, 'Settings to close'); await sleep(300); };
const rows = (b) => b.cdp.eval(`[...document.querySelectorAll('.bp-row')].map((e) => ({ id: e.dataset.profileId, name: e.dataset.profileName, meta: e.querySelector('.bp-meta')?.textContent.trim() }))`);
function liveCanary() {
  const snap = {};
  for (const d of fs.readdirSync(LIVE_HOME).filter((n) => n === '.claude' || n.startsWith('.claude-')).map((n) => path.join(LIVE_HOME, n))) {
    let links = ''; try { links = sh('find', [d, '-maxdepth', '1', '-type', 'l', '-printf', '%f->%l\\n']).split('\n').sort().join('|'); } catch {}
    let mcp = ''; for (const f of [path.join(d, '.claude.json'), path.join(LIVE_HOME, '.claude.json')]) { try { mcp += Object.keys(JSON.parse(fs.readFileSync(f, 'utf8')).mcpServers || {}).sort().join(',') + ';'; } catch {} }
    snap[d] = md5(links) + ':' + md5(mcp) + ` (${links.split('|').filter(Boolean).length} symlinks)`;
  }
  return snap;
}

/** Run `snippet` in the MAIN process through the Node inspector (--inspect): a hidden window with node integration = a FOREIGN webContents. */
async function inMain(b, expression) {
  const list = await (await fetch(`http://127.0.0.1:${b.inspectPort}/json/list`)).json();
  const c = await Cdp.connect(list[0].webSocketDebuggerUrl);
  try {
    // includeCommandLineAPI exposes `require` (the DevTools-for-Node console API); `process.mainModule` is undefined under Electron's loader
    const r = await c.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, includeCommandLineAPI: true }, 30000);
    if (r.exceptionDetails) throw new Error(`main eval threw: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  } finally { c.close(); }
}

// ═════════════════════════════════════ main ═════════════════════════════════════
const before = liveCanary();
const sitePort = await startSite();
const BASE = `http://127.0.0.1:${sitePort}`;
// every workspace gets its OWN urls (?ws=N): the views of a workspace that is not selected stay live debug targets, and a jar read must hit the right one
const P = (n, extra = '') => `${BASE}/profiles.html?ws=${n}${extra}`;
const A = (n) => `${BASE}/tabs-a.html?ws=${n}`;
const PQ = (n) => `/profiles.html?ws=${n}`;
const AQ = (n) => `/tabs-a.html?ws=${n}`;
const COLOR_P = [0x8e, 0x44, 0xad];
console.log(`[rig] app ${APP_DIR} label ${LABEL} arms ${[...ARMS].join(',')} out ${OUT}\n[rig] fixture: shared site (scripts/fixtures/browser-site/server.mjs) on ${BASE}`);
const world = seedWorld(path.join(RIG_DIR, 'world'));
let b = null;
const S = { main: MAIN_ID, other: OTHER_ID, doomed: DOOMED_ID, sidPre: sidOf(), sidDoomed: sidOf() };
const MAIN = ['update', 'settings', 'attach', 'cli', 'restore', 'delete'].some((a) => ARMS.has(a));
try {
  seedSignIns(world, BASE, { [MAIN_ID]: S.sidPre, [DOOMED_ID]: S.sidDoomed });
  const ws1 = world.ws1.id, ws2 = world.ws2.id, ws3 = world.ws3.id;
  const profileShape = (w) => JSON.stringify(profilesOnDisk(w).map((p) => [p.id, p.name, p.createdAt]));
  const records = (w) => JSON.stringify(readStore(w).workspaces.map((x) => [x.id, x.browserProfileId ?? null]));

  // ────────────── update: the FIRST start of this build on a pre-update store ──────────────
  if (MAIN) b = await boot(world, 'boot1');
  if (ARMS.has('update')) {
    await softWait(() => profilesOnDisk(world).some((p) => p.name === 'Principal'), 10000, 'the adoption on disk');
    const ps = profilesOnDisk(world);
    clause('update', 'several-profiles-the-oldest-is-adopted-as-principal', ps.length === 3 && ps.find((p) => p.id === MAIN_ID)?.name === 'Principal' && ps.find((p) => p.id === OTHER_ID)?.name === 'Other' && ps.find((p) => p.id === DOOMED_ID)?.name === 'Doomed', `store.json browserProfiles = ${profileShape(world)} (oldest ${MAIN_ID}, listed second)`);
    await openBrowserPane(b);
    await typeUrl(b, P(1));
    await softWait(async () => (await tabs(b))[0]?.label.includes('Profiles fixture'), 20000, 'ws1 tab to load');
    const c1 = await chip(b), j1 = await jarOf(b, PQ(1));
    clause('update', 'existing-workspace-with-no-record-carries-it-after-the-update', c1.id === MAIN_ID && /Principal/.test(c1.label) && !wsRec(world, ws1).browserProfileId, `ws1 (no record before the update): chip ${JSON.stringify(c1)}; record ${wsRec(world, ws1).browserProfileId ?? '<none>'}`);
    clause('update', 'the-adopted-profiles-sign-in-still-works', j1 === S.sidPre, `ws1 /whoami = ${j1} (the sign-in written before the update: ${S.sidPre})`);
    await selectWorkspace(b, 'e2e/bp400-2');
    await openBrowserPane(b);
    await typeUrl(b, P(2));
    await softWait(async () => (await tabs(b))[0]?.label.includes('Profiles fixture'), 20000, 'ws2 tab to load');
    const c2 = await chip(b), j2 = await jarOf(b, PQ(2));
    clause('update', 'workspace-attached-to-a-younger-profile-carries-the-principal', c2.id === MAIN_ID && j2 === S.sidPre, `ws2 (recorded ${OTHER_ID}): chip ${JSON.stringify(c2)}; /whoami = ${j2}`);
    await selectWorkspace(b, 'e2e/bp400-1');
    const after1 = [profileShape(world), records(world)];
    await teardown(b, 'graceful'); b = null;
    b = await boot(world, 'boot1b');
    await openBrowserPane(b);
    await softWait(async () => (await viewTargets(b)).some((t) => t.url.includes(PQ(1))), 25000, 'the restored view');
    await sleep(1500);
    const after2 = [profileShape(world), records(world)], j1b = await jarOf(b, PQ(1));
    clause('update', 'second-start-changes-nothing', JSON.stringify(after1) === JSON.stringify(after2) && j1b === S.sidPre, `profiles ${after2[0]}; records ${after2[1]}; identical to the first start: ${JSON.stringify(after1) === JSON.stringify(after2)}; ws1 still ${j1b}`);
    await teardown(b, 'graceful'); b = null;

    // ── ONE existing profile, then NONE: own worlds, same two starts ──
    for (const [kind, profiles] of [['one', [{ id: MAIN_ID, name: 'Staging admin', createdAt: 1000 }]], ['zero', []]]) {
      const w = seedWorld(path.join(RIG_DIR, `world-${kind}`), { profiles, records: [] });
      const pre = sidOf();
      if (profiles.length) seedSignIns(w, BASE, { [MAIN_ID]: pre });
      b = await boot(w, `boot-${kind}`);
      await softWait(() => profilesOnDisk(w).some((p) => p.name === 'Principal'), 10000, 'the adoption on disk');
      const made = profilesOnDisk(w);
      await openBrowserPane(b);
      let sid = pre;
      if (!profiles.length) {
        await typeUrl(b, `${BASE}/signin`);
        await softWait(async () => (await pageText(b, '/signin'))?.startsWith('signed-in'), 15000, 'sign-in page');
        sid = ((await pageText(b, '/signin')) ?? '').replace('signed-in ', '').trim();
      }
      await typeUrl(b, P(1));
      await softWait(async () => (await tabs(b))[0]?.label.includes('Profiles fixture'), 20000, 'the fixture');
      const j = await jarOf(b, PQ(1)), c = await chip(b);
      const first = profileShape(w);
      await sleep(2500);
      await teardown(b, 'graceful'); b = null;
      b = await boot(w, `boot-${kind}2`);
      await openBrowserPane(b);
      await softWait(async () => (await viewTargets(b)).some((t) => t.url.includes(PQ(1))), 25000, 'the restored view');
      await sleep(1500);
      const j2x = await jarOf(b, PQ(1));
      clause('update', kind === 'one' ? 'one-profile-is-adopted-with-its-sign-in-and-a-second-start-changes-nothing' : 'zero-profiles-one-principal-is-created-and-a-second-start-changes-nothing',
        made.length === 1 && made[0].name === 'Principal' && (profiles.length ? made[0].id === MAIN_ID : /^bp-[0-9a-f]{12}$/.test(made[0].id)) && c.id === made[0].id && /^[0-9a-f]{16}$/.test(sid) && j === sid && j2x === sid && profileShape(w) === first,
        `after the first start ${first}; chip ${JSON.stringify(c)}; /whoami ${j} then ${j2x} (signed in as ${sid}); after the second start ${profileShape(w)}`);
      await teardown(b, 'term'); b = null;
    }
    if (MAIN) b = await boot(world, 'boot1c');
  }

  // ── settings: Settings > Browser ──
  if (ARMS.has('settings')) {
    await openSettings(b);
    await softWait(async () => (await rows(b)).some((r) => r.name === 'Principal'), 8000, 'the Principal row');
    const rs = await rows(b);
    const mainRow = await b.cdp.eval(`(() => { const e = document.querySelector('.bp-row[data-profile-main]'); return e ? { id: e.dataset.profileId, name: e.dataset.profileName, buttons: [...e.querySelectorAll('button')].length, unencrypted: !!e.querySelector('[data-profile-unencrypted]') } : null; })()`);
    clause('settings', 'settings-names-the-principal-and-offers-no-rename-or-delete', rs.length === 3 && mainRow?.id === MAIN_ID && mainRow.name === 'Principal' && mainRow.buttons === 0 && mainRow.unencrypted, `principal row ${JSON.stringify(mainRow)}; rows ${JSON.stringify(rs.map((r) => [r.name, r.meta]))}`);
    const eph = await b.cdp.eval(`document.querySelector('[data-bp-ephemeral]')?.textContent.trim() ?? null`);
    clause('settings', 'settings-names-ephemeral-browsing', eph === 'Ephemeral browsing: 0 workspaces', `ephemeral line ${JSON.stringify(eph)}`);
    const warn = await b.cdp.eval(`document.querySelector('[data-profile-warning="at-rest"]')?.textContent ?? null`);
    clause('settings', 'unencrypted-storage-warning-stays', !!warn && /UNENCRYPTED on disk/.test(warn), `warning = ${JSON.stringify(warn)}`);
    clause('settings', 'no-form-creates-a-profile', await b.cdp.eval(`!document.querySelector('[data-bp-create], input[aria-label="New profile name"]')`), 'no create button / name input in the dialog');
    // an OLDER profile can still be renamed (same id), never to "Principal"
    await clickSel(b, '[data-bp-rename]', 0);
    await waitFor(() => b.cdp.eval(`!!document.querySelector('input[aria-label^="New name for"]')`), 8000, 'the rename input');
    await typeInto(b, 'input[aria-label^="New name for"]', 'principal');
    await b.cdp.key('Enter', 'Enter', 13);
    await softWait(async () => !!(await b.cdp.eval(`document.querySelector('[data-bp-error]')`)), 8000, 'the duplicate refusal');
    const err = await b.cdp.eval(`document.querySelector('[data-bp-error]')?.textContent ?? null`);
    await typeInto(b, 'input[aria-label^="New name for"]', 'Other admin');
    await b.cdp.key('Enter', 'Enter', 13);
    await softWait(() => profilesOnDisk(world).some((p) => p.id === OTHER_ID && p.name === 'Other admin'), 8000, 'the rename on disk');
    clause('settings', 'an-older-profile-renames-with-the-same-id-never-to-principal', /already exists/.test(err ?? '') && profilesOnDisk(world).some((p) => p.id === OTHER_ID && p.name === 'Other admin') && profilesOnDisk(world).filter((p) => p.name.toLowerCase() === 'principal').length === 1, `refusal ${JSON.stringify(err)}; disk ${profileShape(world)}`);
    saveShot('settings-renderer.png', await b.cdp.shot());
    await closeSettings(b);
  }

  // ── attach: the panel's URL bar ──
  if (ARMS.has('attach')) {
    await selectWorkspace(b, 'e2e/bp400-1');
    await openBrowserPane(b);
    if ((await tabs(b)).length === 1) await typeUrl(b, P(1));
    await waitFor(async () => (await tabs(b))[0]?.label.includes('Profiles fixture'), 20000, 'tab 1 to load the profiles fixture');
    await clickSel(b, '.browser-tab-new');
    await waitFor(async () => (await tabs(b)).length === 2, 10000, 'a 2nd tab');
    await typeUrl(b, A(1));
    await waitFor(async () => (await tabs(b))[1]?.label.includes('Tabs fixture A'), 20000, 'tab 2 to load fixture A');
    const preTabs = await tabs(b);
    const c0 = await chip(b);
    clause('attach', 'ctl/starts-on-the-principal', c0.id === MAIN_ID && /Principal/.test(c0.label) && !wsRec(world, ws1).browserProfileId, `chip ${JSON.stringify(c0)}; ws1 record profile=${wsRec(world, ws1).browserProfileId ?? '<none>'}`);

    await clickSel(b, '[data-browser-profile-chip]');
    await waitFor(() => b.cdp.eval(`!!document.querySelector('[data-browser-profile-bar]')`), 10000, 'the profile bar');
    const choices = await b.cdp.eval(`[...document.querySelectorAll('[data-profile-choice]')].map((e) => [e.dataset.profileChoice, e.textContent.trim(), e.getAttribute('aria-checked')])`);
    clause('attach', 'url-bar-names-the-principal-and-ephemeral-browsing', JSON.stringify(choices) === JSON.stringify([[MAIN_ID, 'Principal', 'true'], ['', 'Ephemeral', 'false']]), `choices ${JSON.stringify(choices)}`);
    saveShot('chip-bar-renderer.png', await b.cdp.shot());

    await chooseProfile(b, '');
    const c1 = await chip(b);
    clause('attach', 'chip-shows-ephemeral-browsing', c1.id === '' && /Ephemeral/.test(c1.label), `chip ${JSON.stringify(c1)}`);
    clause('attach', 'ephemeral-choice-is-recorded-on-the-workspace', wsRec(world, ws1).browserProfileId === 'ephemeral' && wsRec(world, ws2).browserProfileId === OTHER_ID, `store.json ws1.browserProfileId=${wsRec(world, ws1).browserProfileId}; ws2=${wsRec(world, ws2).browserProfileId ?? '<none>'}`);
    const postTabs = await tabs(b);
    clause('attach', 'every-tab-is-rebuilt-in-place-same-ids-and-urls', safe(() => postTabs.length === 2 && postTabs.map((t) => t.id).join() === preTabs.map((t) => t.id).join() && postTabs.map((t) => t.tip).join() === preTabs.map((t) => t.tip).join() && postTabs.findIndex((t) => t.active) === preTabs.findIndex((t) => t.active)), `before ${JSON.stringify(preTabs.map((t) => [t.id, t.tip, t.active]))} → after ${JSON.stringify(postTabs.map((t) => [t.id, t.tip, t.active]))}`);
    const mine = async () => (await viewTargets(b)).filter((t) => t.url.includes('ws=1'));
    await softWait(async () => (await mine()).length === 2, 15000, 'two live loaded views');
    clause('attach', 'no-view-leaked-by-the-rebuild', (await mine()).length === 2, `ws1 page targets = ${(await mine()).length} (2 tabs → 2 views; a leak would show 4)`);
    // the ACTIVE tab (2) is fixture A (red): the rebuilt, re-composited view must be on screen
    const wantA = [0xd6, 0x27, 0x28];
    const pA = await holderColor(b, 'attach-painted-A', wantA, 8000);
    clause('attach', 'rebuilt-active-view-is-painted-on-screen', near(pA.color, wantA), `compositor pixel at the page area = ${hex(pA.color)} (want fixture A ${hex(wantA)}; ${pA.tries} grim tries)`);
    const j0 = await jarOf(b, PQ(1));
    clause('attach', 'ephemeral-jar-is-signed-out', j0 === 'anon', `/whoami from tab 1 = ${j0} (the principal is signed in as ${S.sidPre})`);
    clause('attach', 'ephemeral-partition-is-not-on-disk', partDirs(world).every((d) => !d.startsWith('orchestra-browser-')), `Partitions/ entries ${JSON.stringify(partDirs(world))} — an ephemeral (non-persist:) partition leaves no directory`);
    // F9: a sign-in made in the EPHEMERAL session must not resurface when the workspace returns to it later
    await typeUrl(b, `${BASE}/signin`);
    await softWait(async () => (await pageText(b, '/signin'))?.startsWith('signed-in'), 15000, 'ephemeral sign-in');
    S.ephSid = ((await pageText(b, '/signin')) ?? '').replace('signed-in ', '').trim();
    await typeUrl(b, A(1));
    await softWait(async () => (await tabs(b))[1]?.label.includes('Tabs fixture A'), 15000, 'tab 2 back on fixture A');
    const jEph = await jarOf(b, AQ(1));
    clause('attach', 'ctl/ephemeral-sign-in-visible-before-the-return', /^[0-9a-f]{16}$/.test(S.ephSid) && jEph === S.ephSid, `ephemeral /whoami = ${jEph}`);

    await chooseProfile(b, MAIN_ID);
    const j1a = await jarOf(b, PQ(1));
    clause('attach', 'returning-to-the-principal-removes-the-record-and-signs-in-again', !wsRec(world, ws1).browserProfileId && j1a === S.sidPre && (await chip(b)).id === MAIN_ID, `record ${wsRec(world, ws1).browserProfileId ?? '<none>'}; /whoami = ${j1a}`);
    saveShot('attached-renderer.png', await b.cdp.shot());
    grim('attached-compositor.png');

    // sign in on the ACTIVE tab (2): every tab of the workspace shares the profile's jar
    await typeUrl(b, `${BASE}/signin`);
    await softWait(async () => (await pageText(b, '/signin'))?.startsWith('signed-in'), 15000, 'sign-in page');
    const sid = ((await pageText(b, '/signin')) ?? '').replace('signed-in ', '').trim();
    await typeUrl(b, A(1));
    await softWait(async () => (await tabs(b))[1]?.label.includes('Tabs fixture A'), 15000, 'tab 2 back on fixture A');
    const jar1 = await jarOf(b, PQ(1)), jar2 = await jarOf(b, AQ(1));
    S.sid1 = sid;
    clause('attach', 'one-sign-in-is-shared-by-all-the-tabs', /^[0-9a-f]{16}$/.test(sid) && jar1 === sid && jar2 === sid, `signed in on tab 2 (sid ${sid}); /whoami from tab 1 = ${jar1}, tab 2 = ${jar2}`);
    // the SIGN-IN itself must land in the profile's persistent cookie DB (the partition DIRECTORY alone proves nothing)
    let rows1 = null;
    await softWait(() => { rows1 = cookieRows(world, MAIN_ID); return Array.isArray(rows1) && rows1.some((r) => r[1] === 'sid' && r[4] === sid); }, 12000, 'the sign-in in the profile cookie DB');
    const sidRow = Array.isArray(rows1) ? rows1.find((r) => r[1] === 'sid') : null;
    clause('attach', 'warning-matches-the-cookie-db-sign-in-is-stored-in-clear', !!sidRow && sidRow[4] === sid && sidRow[5] === 0, `profile cookie DB row for sid: value=${sidRow ? JSON.stringify(sidRow[4]) : '<none>'} encrypted_value bytes=${sidRow ? sidRow[5] : '<none>'} — the warning says "UNENCRYPTED on disk": it must be TRUE`);
    clause('attach', 'profile-partition-holds-the-sign-in-on-disk', Array.isArray(rows1) && rows1.some((r) => r[1] === 'sid' && r[4] === sid) && partDirs(world).every((d) => !d.startsWith('orchestra-browser-')), `Partitions/ = ${JSON.stringify(partDirs(world))}; cookie DB of the principal (copy) = ${JSON.stringify(rows1)}`);

    // a second workspace shares the sign-in with nothing to attach
    await selectWorkspace(b, 'e2e/bp400-2');
    await openBrowserPane(b);
    await typeUrl(b, P(2, '&e=1'));
    await softWait(async () => (await tabs(b))[0]?.tip?.includes('&e=1'), 15000, 'ws2 on the fixture');
    const j2b = await jarOf(b, 'ws=2&e=1');
    clause('attach', 'two-workspaces-share-one-profile-and-its-sign-in', j2b === sid, `ws2 /whoami = ${j2b} (want ${sid})`);
    await chooseProfile(b, '');
    const j2c = await jarOf(b, 'ws=2&e=1');
    clause('attach', 'detach-returns-to-ephemeral-signed-out', j2c === 'anon' && wsRec(world, ws2).browserProfileId === 'ephemeral', `after choosing Ephemeral: /whoami = ${j2c}; ws2 record ${wsRec(world, ws2).browserProfileId}`);
    // the RENDERER's own view of who carries the profile (Settings counts from its workspace store): the choice must reach it
    const usage = async () => { await openSettings(b); const v = [(await rows(b)).find((r) => r.id === MAIN_ID)?.meta ?? null, await b.cdp.eval(`document.querySelector('[data-bp-ephemeral]')?.textContent.trim() ?? null`)]; await closeSettings(b); return v; };
    const u1 = await usage();
    clause('attach', 'settings-usage-count-follows-a-detach', /^2 workspaces\b/.test(u1[0] ?? '') && u1[1] === 'Ephemeral browsing: 1 workspace', `Settings ${JSON.stringify(u1)} with ws2 in ephemeral browsing`);
    await selectWorkspace(b, 'e2e/bp400-1');
    await sleep(800);
    const j1b = await jarOf(b, PQ(1));
    clause('attach', 'detaching-one-workspace-leaves-the-others-sign-in', j1b === sid, `ws1 /whoami = ${j1b} (want ${sid})`);
    // ws1 once more to ephemeral: the sign-in it made there earlier must be gone
    await chooseProfile(b, '');
    const jo = await jarOf(b, PQ(1));
    clause('attach', 'an-old-ephemeral-sign-in-never-resurfaces', jo === 'anon', `ws1 back on ephemeral: /whoami = ${jo} (its earlier ephemeral sign-in was ${S.ephSid})`);
    await chooseProfile(b, MAIN_ID);
    await selectWorkspace(b, 'e2e/bp400-2');
    await chooseProfile(b, MAIN_ID);
    const u2 = await usage();
    clause('attach', 'settings-usage-count-follows-a-return', /^3 workspaces\b/.test(u2[0] ?? '') && u2[1] === 'Ephemeral browsing: 0 workspaces', `Settings ${JSON.stringify(u2)} after both came back`);
    await selectWorkspace(b, 'e2e/bp400-1');
  }

  // ── cli (#1187): every window action by command, from an agent (ws2), for its own and another workspace; the open window shows each change ──
  if (ARMS.has('cli')) {
    const agent = (args) => cliAs(world, world.ws2, args);
    const json = (args) => { const r = agent([...args, '--json']); try { return { ...r, v: JSON.parse(r.out) }; } catch { return { ...r, v: null }; } };
    const rowNames = async () => (await rows(b)).map((r) => r.name);
    await selectWorkspace(b, 'e2e/bp400-1');

    // profiles: Settings stays open while the commands change the list
    await openSettings(b);
    const before = await rowNames();
    const made = agent(['profile', 'create', 'Agent made']);
    await softWait(async () => (await rowNames()).includes('Agent made'), 8000, 'the new row in the open dialog');
    const afterCreate = await rowNames();
    clause('cli', 'create-shows-in-the-open-settings-at-once', made.code === 0 && !before.includes('Agent made') && afterCreate.includes('Agent made'), `profile create → rc ${made.code}; rows ${JSON.stringify(before)} -> ${JSON.stringify(afterCreate)}`);
    saveShot('cli-settings-after-create.png', await b.cdp.shot());
    const dup = agent(['profile', 'create', 'Agent made']);
    const main = agent(['profile', 'delete', 'Principal']);
    clause('cli', 'the-windows-refusals', dup.code === 1 && /already|name/i.test(dup.out) && main.code === 1 && /principal/i.test(main.out), `duplicate → ${dup.code} ${dup.out.slice(0, 90)} | delete Principal → ${main.code} ${main.out.slice(0, 90)}`);
    const renamed = agent(['profile', 'rename', 'Agent made', 'Agent renamed']);
    await softWait(async () => (await rowNames()).includes('Agent renamed'), 8000, 'the renamed row');
    const afterRename = await rowNames();
    const gone = agent(['profile', 'delete', 'Agent renamed']);
    await softWait(async () => !(await rowNames()).includes('Agent renamed'), 15000, 'the row to go');
    const afterDelete = await rowNames();
    clause('cli', 'rename-and-delete-show-in-the-open-settings', renamed.code === 0 && afterRename.includes('Agent renamed') && gone.code === 0 && !afterDelete.includes('Agent renamed'), `rename rc ${renamed.code} rows ${JSON.stringify(afterRename)}; delete rc ${gone.code} ${gone.out.slice(0, 80)} rows ${JSON.stringify(afterDelete)}`);

    // synchro Chrome: the dialog polls the same service the command writes
    const csSites = () => b.cdp.eval(`(document.querySelector('[data-cs]')?.textContent ?? '')`);
    const ex = agent(['chrome-sync', 'exclude', 'example.com']);
    await softWait(async () => (await csSites()).includes('example.com'), 6000, 'the excluded site in the dialog');
    const exDup = agent(['chrome-sync', 'exclude', 'example.com']);
    const exBad = agent(['chrome-sync', 'exclude', 'not a site']);
    const off = agent(['chrome-sync', 'set', 'off']);
    await softWait(async () => (await b.cdp.eval(`document.querySelector('[data-cs-enabled]')?.checked`)) === false, 6000, 'the toggle off');
    const offSeen = await b.cdp.eval(`document.querySelector('[data-cs-enabled]')?.checked`);
    await b.cdp.eval(`document.querySelector('[data-cs-site="example.com"]')?.scrollIntoView({ block: 'center' })`);
    await sleep(300);
    saveShot('cli-settings-chrome-sync.png', await b.cdp.shot());
    const st = json(['chrome-sync', 'state']);
    clause('cli', 'chrome-sync-by-command', ex.code === 0 && (await csSites()).includes('example.com') && exDup.code === 1 && exBad.code === 1 && off.code === 0 && offSeen === false && st.v?.enabled === false && st.v?.excludedSites?.join() === 'example.com',
      `exclude ${ex.code}; dup ${exDup.code} « ${exDup.out.slice(0, 80)} »; invalid ${exBad.code} « ${exBad.out.slice(0, 60)} »; set off ${off.code}, checkbox ${offSeen}; state ${JSON.stringify(st.v)}`);
    agent(['chrome-sync', 'set', 'on']); agent(['chrome-sync', 'include', 'example.com']);
    await closeSettings(b);

    // the panel: close / open for the workspace on screen, then for another one without changing the workspace shown
    const paneShown = () => b.cdp.eval(`!!document.querySelector('.browser-tabs')`);
    const activeBranch = () => b.cdp.eval(`document.querySelector('.ws-item.active')?.textContent ?? ''`);
    await openBrowserPane(b);
    const c1 = agent(['panel', 'close', 'e2e/bp400-1']);
    await softWait(async () => !(await paneShown()), 6000, 'the pane to close');
    const closed = !(await paneShown());
    const o1 = agent(['panel', 'open', 'e2e/bp400-1']);
    await softWait(paneShown, 8000, 'the pane to open');
    clause('cli', 'panel-close-and-open', c1.code === 0 && closed && o1.code === 0 && (await paneShown()), `close rc ${c1.code} → pane gone ${closed}; open rc ${o1.code} → pane shown ${await paneShown()}`);
    const own = agent(['panel', 'open', ws2]);
    const nav = agent(['panel', 'navigate', ws2, P(2, '&cli=1')]);
    const still = await activeBranch();
    const state2 = json(['panel', 'state', ws2]);
    clause('cli', 'another-workspaces-panel-does-not-change-what-is-shown', own.code === 0 && nav.code === 0 && still.includes('bp400-1') && state2.v?.open === true && String(state2.v?.tabs?.[0]?.url ?? state2.v?.url ?? '').includes('cli=1'),
      `open/navigate ws2 rc ${own.code}/${nav.code}; workspace on screen still ${JSON.stringify(still.slice(0, 40))}; state open ${state2.v?.open} url ${state2.v?.tabs?.[0]?.url ?? state2.v?.url}`);
    await selectWorkspace(b, 'e2e/bp400-2');
    await softWait(paneShown, 8000, 'ws2 pane');
    await softWait(async () => (await urlBar(b))?.includes('cli=1'), 15000, 'ws2 url bar');
    clause('cli', 'the-window-shows-the-commands-page', (await paneShown()) && (await urlBar(b))?.includes('cli=1'), `ws2 pane shown, URL bar ${await urlBar(b)}`);
    const painted = await holderColor(b, 'cli-panel-by-command', COLOR_P); // the composed window: the native view is not in a renderer capture
    clause('cli', 'the-commands-page-is-painted-on-screen', near(painted.color, COLOR_P), `compositor colour at the pane ${hex(painted.color)} (fixture ${hex(COLOR_P)})`);
    const n0 = (await tabs(b)).length;
    const tn = agent(['panel', 'tab-new', ws2, P(2, '&tab=2')]);
    await softWait(async () => (await tabs(b)).length === n0 + 1, 8000, 'the new tab');
    const opened = (await tabs(b));
    const tc = agent(['panel', 'tab-close', ws2, opened.at(-1).id]);
    await softWait(async () => (await tabs(b)).length === n0, 8000, 'the tab to go');
    const tbad = agent(['panel', 'tab-close', ws2, 't999']);
    clause('cli', 'tabs-by-command', tn.code === 0 && opened.length === n0 + 1 && tc.code === 0 && (await tabs(b)).length === n0 && tbad.code === 1, `tabs ${n0} -> ${opened.length} -> ${(await tabs(b)).length}; unknown tab rc ${tbad.code} ${tbad.out.slice(0, 60)}`);

    // profile attach, from ws2 onto ANOTHER workspace (ws1): the open window's chip follows, the sign-in goes and comes back
    await selectWorkspace(b, 'e2e/bp400-1');
    await openBrowserPane(b);
    await typeUrl(b, P(1, '&cli=attach'));
    await softWait(async () => /^[0-9a-f]{16}$/.test(await jarOf(b, PQ(1))), 20000, 'ws1 signed in'); // whichever sign-in the earlier arms left
    const jar0 = await jarOf(b, PQ(1)), chip0 = await chip(b);
    const eph = agent(['profile', 'attach', 'e2e/bp400-1', 'ephemeral']);
    await softWait(async () => (await chip(b))?.id === '', 20000, 'the chip to read ephemeral');
    await sleep(1500);
    const jar1 = await jarOf(b, PQ(1)), chip1 = await chip(b);
    const unknown = agent(['profile', 'attach', 'e2e/bp400-1', 'nope']);
    const back = agent(['profile', 'attach', 'e2e/bp400-1', 'Principal']);
    await softWait(async () => (await chip(b))?.id === MAIN_ID, 20000, 'the chip back on the principal');
    await sleep(1500);
    const jar2 = await jarOf(b, PQ(1));
    clause('cli', 'attach-another-workspace-shows-in-the-window', eph.code === 0 && chip0?.id === MAIN_ID && chip1?.id === '' && /^[0-9a-f]{16}$/.test(jar0) && jar1 === 'anon' && unknown.code === 1 && back.code === 0 && jar2 === jar0,
      `chip ${JSON.stringify(chip0)} -> ${JSON.stringify(chip1)}; jar ${jar0} -> ${jar1} -> ${jar2}; unknown profile rc ${unknown.code} « ${unknown.out.slice(0, 80)} »`);
    await selectWorkspace(b, 'e2e/bp400-2');

    // the agent's page still has no bridge to the app
    const t0 = (await viewTargets(b))[0];
    let pb = '<no target>';
    if (t0) { const c = await Cdp.connect(t0.webSocketDebuggerUrl); try { pb = await c.eval(`JSON.stringify([typeof window.orchestra, typeof require, typeof process])`); } finally { c.close(); } }
    clause('cli', 'agents-page-has-no-ipc-bridge', pb === '["undefined","undefined","undefined"]', `panel page: ${pb}`);

    // design mode: armed by command (the button shows it), a click picks, the result is read by command
    const armedBtn = () => b.cdp.eval(`document.querySelector('.browser-design-btn')?.getAttribute('aria-pressed')`);
    const arm = agent(['panel', 'design-arm', ws2]);
    await softWait(async () => (await armedBtn()) === 'true', 6000, 'the design button armed');
    const armed = await armedBtn();
    await sleep(600);
    saveShot('cli-design-armed.png', await b.cdp.shot());
    const pageT = (await viewTargets(b)).find((x) => x.url.includes(PQ(2)));
    if (pageT) { const c = await Cdp.connect(pageT.webSocketDebuggerUrl); try { await c.click(30, 30); } finally { c.close(); } }
    await softWait(async () => (await armedBtn()) === 'false', 8000, 'the pick to disarm');
    const res = json(['panel', 'design-result', ws2]);
    const shotFile = res.v?.pick?.screenshotPath;
    clause('cli', 'design-mode-by-command', arm.code === 0 && armed === 'true' && res.v?.armed === false && !!res.v?.pick?.selector && !res.v?.pick?.screenshotBase64 && !!shotFile && fs.existsSync(shotFile),
      `arm rc ${arm.code}, button aria-pressed ${armed}; result selector ${JSON.stringify(res.v?.pick?.selector)} screenshot file ${shotFile ? fs.statSync(shotFile).size + ' B' : '<none>'}`);

    // a Bloc HTML's pending link: a sub-frame asks to navigate, the command reads and answers the same confirmation the window shows
    await b.cdp.eval(`(() => { const f = document.createElement('iframe'); f.id = 'rig-bloc'; f.sandbox = 'allow-scripts allow-top-navigation-by-user-activation'; f.style.cssText = 'position:fixed;left:0;top:0;width:200px;height:80px;z-index:99999'; f.srcdoc = '<a href="https://example.invalid/rig-bloc" style="display:block;width:200px;height:80px">go</a>'; document.body.appendChild(f); return true; })()`);
    await sleep(800);
    await clickSel(b, '#rig-bloc');
    await softWait(async () => json(['bloc', 'pending']).v?.url, 8000, 'the pending link');
    const pend = json(['bloc', 'pending']).v;
    const domHas = () => b.cdp.eval(`document.body.textContent.includes('example.invalid/rig-bloc')`);
    const shownBefore = await domHas();
    saveShot('cli-bloc-pending.png', await b.cdp.shot());
    const no = agent(['bloc', 'answer', pend?.id ?? 'x', 'no']);
    await softWait(async () => !(await domHas()), 6000, 'the confirmation to go');
    const stale = agent(['bloc', 'answer', pend?.id ?? 'x', 'no']);
    clause('cli', 'bloc-link-read-and-answered', pend?.url === 'https://example.invalid/rig-bloc' && shownBefore && no.code === 0 && !(await domHas()) && stale.code === 1, `pending ${JSON.stringify(pend?.url)}; confirmation in the window ${shownBefore} -> ${await domHas()}; answer rc ${no.code}; again rc ${stale.code} « ${stale.out.slice(0, 60)} »`);
    await b.cdp.eval(`document.querySelector('#rig-bloc')?.remove()`);

    // the window's own preferences
    const rowVar = () => b.cdp.eval(`[...document.querySelectorAll('[style*="--sb-row-h"]')][0]?.style.getPropertyValue('--sb-row-h') ?? null`);
    const h0 = await rowVar();
    const set = agent(['settings', 'set', 'ui.sidebar.row-height', '34']);
    await softWait(async () => (await rowVar()) === '34px', 6000, 'the sidebar row height');
    const got = agent(['settings', 'get', 'ui.sidebar.row-height']);
    const badSound = agent(['settings', 'set', 'ui.sound', 'boom']);
    clause('cli', 'window-preferences-by-command', set.code === 0 && h0 !== '34px' && (await rowVar()) === '34px' && got.out.trim() === '34' && badSound.code === 1, `row height ${h0} -> ${await rowVar()}; get ${got.out.trim()}; unknown sound rc ${badSound.code}`);

    // the login terminal the window draws: stop it, and the app's own refusal of a bad URL comes back
    const lstop = agent(['account', 'login-stop', 'rig-bp400']);
    const lurl = agent(['account', 'login-open-url', 'rig-bp400', 'not-a-url']);
    clause('cli', 'login-terminal-by-command', lstop.code === 0 && lurl.code === 1 && /not a web url/.test(lurl.out), `login-stop rc ${lstop.code} ${lstop.out.slice(0, 80)}; bad url rc ${lurl.code} « ${lurl.out.slice(0, 80)} »`);

    // the journal: one line per write, none per read
    const log = agent(['log', 'calls', '--json']);
    let lines = [];
    try { lines = JSON.parse(log.out); } catch {}
    const methods = lines.map((l) => l.method);
    clause('cli', 'each-write-is-journaled', methods.includes('browserProfileDelete') && methods.includes('browserProfileAttach') && methods.includes('browserShow') && methods.includes('answerBlocNavigation') && !methods.includes('browserState') && lines.some((l) => l.outcome === 'refused') && lines.every((l) => l.caller === ws2),
      `${lines.length} lines; methods ${[...new Set(methods)].join(',')}; callers ${[...new Set(lines.map((l) => l.caller))].join(',')}`);
    await selectWorkspace(b, 'e2e/bp400-1');

    // ── no app open: the daemon serves its records, the rest is refused in one line ──
    const v = await (await fetch(`http://127.0.0.1:${b.port}/json/version`)).json();
    const bc = await Cdp.connect(v.webSocketDebuggerUrl);
    b.cdp.close();
    bc.send('Browser.close').catch(() => {});
    await softWait(() => !pidAlive(b.app.pid), 30000, 'the app to quit');
    bc.close();
    // On a scratch home the app OWNS its daemon and stops it at quit (#462); an install's daemon survives. Start one the app does not own.
    const daemon = spawn(path.join(APP_DIR, 'node_modules/electron/dist/electron'), [APP_DIR, '--ozone-platform=headless', '--password-store=basic'], {
      cwd: APP_DIR, detached: true, stdio: ['ignore', fs.openSync(path.join(RIG_DIR, 'daemon-alone.log'), 'w'), 'inherit'],
      env: { PATH: `${world.stubDir}:/usr/local/bin:/usr/bin:/bin`, HOME: world.fakeHome, XDG_RUNTIME_DIR: XDG, XDG_CONFIG_HOME: path.join(world.fakeHome, '.config'), XDG_CACHE_HOME: path.join(world.fakeHome, '.cache'),
        ORCHESTRA_ROLE: 'hostd', ORCHESTRA_HOME: world.ohome, CLAUDE_CONFIG_DIR: world.cfg, LANG: 'C.UTF-8', ...(process.env.DBUS_SESSION_BUS_ADDRESS ? { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS } : {}) } });
    daemon.unref();
    await softWait(() => agent(['workspace', 'list']).code === 0, 40000, 'the daemon with no app');
    const noApp = agent(['panel', 'open', ws2]);
    const alone = agent(['profile', 'create', 'With no app']);
    const aloneCs = agent(['chrome-sync', 'exclude', 'noapp.test']);
    clause('cli', 'no-app-window-verbs-say-so-records-still-served', !pidAlive(b.app.pid) && noApp.code === 1 && /open Orchestra/.test(noApp.out) && noApp.out.trim().split('\n').length === 1 && alone.code === 0 && profilesOnDisk(world).some((p) => p.name === 'With no app') && aloneCs.code === 0,
      `panel open rc ${noApp.code} « ${noApp.out.trim().slice(0, 120)} »; profile create rc ${alone.code} (on disk ${profilesOnDisk(world).map((p) => p.name).join(',')}); chrome-sync exclude rc ${aloneCs.code} ${aloneCs.out.slice(0, 80)}`);
    // it leads its own group: Chromium rewrites its environ, so the by-home sweep of teardown cannot see all of it
    await closeApp(daemon, { label: 'daemon-alone' });
    await teardown(b, 'term'); b = null;
    b = await boot(world, 'boot-after-cli');
    const after = json(['chrome-sync', 'state']).v;
    await openSettings(b);
    const laterRows = await rows(b);
    await closeSettings(b);
    clause('cli', 'the-next-app-reads-what-was-set-without-it', after?.excludedSites?.includes('noapp.test') && laterRows.some((r) => r.name === 'With no app'), `state in the next app: ${JSON.stringify(after)}; profiles ${JSON.stringify(laterRows.map((r) => r.name))}`);
    agent(['chrome-sync', 'include', 'noapp.test']);
    agent(['profile', 'delete', 'With no app']);
    agent(['panel', 'close', ws2]);
  }

  // ── delete: an older profile nobody can attach any more ──
  if (ARMS.has('delete')) {
    if (!b) { b = await boot(world, 'boot-delete'); }
    await selectWorkspace(b, 'e2e/bp400-1');
    await openBrowserPane(b);
    await typeUrl(b, P(1, '&d=1'));
    await softWait(async () => (await tabs(b)).some((t) => t.tip?.includes('&d=1')), 20000, 'a profiles fixture tab');
    const rowsBefore = cookieRows(world, DOOMED_ID);
    clause('delete', 'ctl/cookie-db-holds-the-sign-in-before-the-delete', Array.isArray(rowsBefore) && rowsBefore.some((r) => r[1] === 'sid' && r[4] === S.sidDoomed), `cookie DB of the profile (copy) = ${JSON.stringify(rowsBefore)} — the on-disk oracle can SEE a sign-in`);
    const mainBefore = cookieRows(world, MAIN_ID), jBefore = await jarOf(b, '&d=1'), tabsBefore = (await tabs(b)).map((t) => t.tip);
    await openSettings(b);
    const rowCount = (await rows(b)).length;
    const doomedIdx = (await rows(b)).filter((r) => r.id !== MAIN_ID).findIndex((r) => r.id === DOOMED_ID);
    await clickSel(b, '[data-bp-delete]', doomedIdx);
    await waitFor(() => b.cdp.eval(`!!document.querySelector('.dialog-actions .danger-primary')`), 8000, 'the delete confirmation');
    saveShot('delete-confirm-renderer.png', await b.cdp.shot());
    await clickSel(b, '.dialog-actions .danger-primary');
    await softWait(async () => (await rows(b)).length === rowCount - 1, 15000, 'the row to disappear');
    clause('delete', 'profile-gone-from-dialog-and-store', (await rows(b)).every((r) => r.id !== DOOMED_ID) && profilesOnDisk(world).every((p) => p.id !== DOOMED_ID), `rows ${JSON.stringify((await rows(b)).map((r) => r.name))}; disk ${profileShape(world)}`);
    await closeSettings(b);
    await softWait(() => wsRec(world, ws3).browserProfileId !== DOOMED_ID, 8000, 'the record to be forgotten');
    clause('delete', 'carriers-detached-in-the-store', wsRec(world, ws3).browserProfileId !== DOOMED_ID, `ws3 record ${wsRec(world, ws3).browserProfileId ?? '<none>'}`);
    const cw1 = await chip(b), jw1 = await jarOf(b, '&d=1');
    clause('delete', 'no-workspace-loses-the-principal', cw1.id === MAIN_ID && jw1 === jBefore && jw1 !== 'anon' && JSON.stringify((await tabs(b)).map((t) => t.tip)) === JSON.stringify(tabsBefore), `ws1: chip ${JSON.stringify(cw1)}, /whoami ${jBefore} → ${jw1}`);
    let rowsAfter = null;
    await softWait(() => { rowsAfter = cookieRows(world, DOOMED_ID); return Array.isArray(rowsAfter) && rowsAfter.length === 0; }, 15000, 'the profile cookie DB to be emptied');
    clause('delete', 'partition-storage-cleared-on-disk', Array.isArray(rowsAfter) && rowsAfter.length === 0, `cookie DB of the deleted profile (copy): ${JSON.stringify(rowsAfter)} (was ${JSON.stringify(rowsBefore)})`);
    const mainAfter = cookieRows(world, MAIN_ID);
    clause('delete', 'another-profile-is-untouched', Array.isArray(mainAfter) && mainAfter.some((r) => r[1] === 'sid') && mainAfter.length === mainBefore.length, `principal cookie DB before ${JSON.stringify(mainBefore)} / after ${JSON.stringify(mainAfter)}`);
    await typeUrl(b, A(1)); // the restore arm expects fixture A on tab 2
    await softWait(async () => (await tabs(b)).some((t) => t.label.includes('Tabs fixture A')), 15000, 'tab 2 back on fixture A');
  }
  // ── restore prep: write storage, graceful quit ──
  if (ARMS.has('restore')) {
    if (!b) b = await boot(world, 'boot-restore');
    await selectWorkspace(b, 'e2e/bp400-1');
    if (!S.sid1) { // arm run alone: sign in first
      await openBrowserPane(b);
      await typeUrl(b, `${BASE}/signin`);
      await softWait(async () => (await pageText(b, '/signin'))?.startsWith('signed-in'), 15000, 'sign-in page');
      S.sid1 = ((await pageText(b, '/signin')) ?? '').replace('signed-in ', '').trim();
      await typeUrl(b, P(1));
      await clickSel(b, '.browser-tab-new');
      await typeUrl(b, A(1));
      await softWait(async () => (await tabs(b))[1]?.label.includes('Tabs fixture A'), 15000, 'tab 2');
    }
    await openBrowserPane(b);
    await clickSel(b, '.browser-tab', 0);
    await waitFor(async () => (await tabs(b))[0]?.active, 8000, 'tab 1 active');
    await typeUrl(b, P(1, '&w=1#set')); // full load (the query differs): the page script writes the storage
    await sleep(1500);
    await typeUrl(b, P(1, '&w=2')); // plain reload: what it shows is what is in the jar, and the URL that gets restored does NOT rewrite it
    await softWait(async () => /"cookie"/.test((await pageText(b, '&w=2')) ?? ''), 15000, 'the readback page');
    const t0 = await pageText(b, '&w=2');
    clause('restore', 'ctl/storage-written-before-quit', /sess=1/.test(t0 ?? '') && /perm=1/.test(t0 ?? '') && /ls1/.test(t0 ?? ''), `profiles.html?ws=1&w=2 (no #set) shows ${JSON.stringify(t0)}`);
    S.tabsBeforeQuit = (await tabs(b)).map((t) => [t.id, t.tip, t.active]);
    // the human puts ws2 in navigation éphémère and signs in there: the CHOICE must survive the restart, the sign-in must not
    await selectWorkspace(b, 'e2e/bp400-2');
    await openBrowserPane(b);
    await chooseProfile(b, '');
    await typeUrl(b, `${BASE}/signin`);
    await softWait(async () => (await pageText(b, '/signin'))?.startsWith('signed-in'), 15000, 'ws2 ephemeral sign-in');
    await typeUrl(b, P(2, '&r=1'));
    await softWait(async () => (await tabs(b))[0]?.tip?.includes('&r=1'), 15000, 'ws2 off /signin');
    await sleep(2500); // past the cookie flush
    await teardown(b, 'graceful'); b = null;
    const st = readStore(world);
    // ws3 gets a DANGLING profile id behind the app's back: it must read as the principal at the next boot
    st.workspaces.find((w) => w.id === ws3).browserProfileId = 'bp-ffffffffffff';
    fs.writeFileSync(world.storeFile, JSON.stringify(st, null, 2));

    // ────────────── boot 2 ──────────────
    b = await boot(world, 'boot2');
    await selectWorkspace(b, 'e2e/bp400-1');
    await openBrowserPane(b);
    await softWait(async () => (await tabs(b)).length === 2 && (await viewTargets(b)).filter((t) => t.url.startsWith('http')).length === 2, 25000, 'both restored tabs to load');
    const rt = (await tabs(b)).map((t) => [t.id, t.tip, t.active]);
    const c = await chip(b);
    clause('restore', 'restored-tabs-keep-profile-and-url', JSON.stringify(rt.map((t) => [t[1], t[2]])) === JSON.stringify(S.tabsBeforeQuit.map((t) => [t[1], t[2]])) && c.id === MAIN_ID, `tabs before quit ${JSON.stringify(S.tabsBeforeQuit.map((t) => [t[1], t[2]]))}; restored ${JSON.stringify(rt.map((t) => [t[1], t[2]]))}; chip ${JSON.stringify(c)}`);
    const jr1 = await jarOf(b, '/profiles.html?ws=1'), jr2 = await jarOf(b, AQ(1));
    clause('restore', 'restored-tabs-come-back-signed-in', S.sid1 && jr1 === S.sid1 && jr2 === S.sid1, `after the restart /whoami from both restored tabs = ${jr1} / ${jr2} (signed in as ${S.sid1})`);
    const ptxt = await pageText(b, '/profiles.html?ws=1');
    clause('restore', 'persistent-cookie-and-localstorage-survive-the-restart', /perm=1/.test(ptxt ?? '') && /ls1/.test(ptxt ?? ''), `restored profiles.html shows ${JSON.stringify(ptxt)}`);
    clause('restore', 'session-cookie-survives-the-restart-in-a-profile', /sess=1/.test(ptxt ?? ''), `restored profiles.html shows ${JSON.stringify(ptxt)} (the page wrote \`sess=1\` WITHOUT an expiry before the quit — Electron alone drops those)`);
    const dbRows = cookieRows(world, MAIN_ID);
    const sessRow = Array.isArray(dbRows) ? dbRows.find((r) => r[1] === 'sess') : null;
    const sessDays = sessRow ? (sessRow[3] / 1e6 - 11644473600 - Date.now() / 1000) / 86400 : null;
    clause('restore', 'promoted-session-cookie-is-persistent-for-30-days-in-the-cookie-db', !!sessRow && sessRow[2] === 1 && sessDays > 29 && sessDays < 31, `cookie DB row ${JSON.stringify(sessRow)} → expires in ${sessDays === null ? 'n/a' : sessDays.toFixed(2)} days`);
    // ws2: still ephemeral and signed out
    await selectWorkspace(b, 'e2e/bp400-2');
    await openBrowserPane(b);
    await typeUrl(b, P(2, '&r=2'));
    await softWait(async () => (await tabs(b))[0]?.tip?.includes('&r=2'), 20000, 'ws2 tab to load');
    const c2 = await chip(b), jr3 = await jarOf(b, 'ws=2&r=2');
    clause('restore', 'ephemeral-choice-survives-a-restart-and-is-signed-out', c2.id === '' && /Ephemeral/.test(c2.label) && wsRec(world, ws2).browserProfileId === 'ephemeral' && jr3 === 'anon' && partDirs(world).every((d) => !d.startsWith('orchestra-browser-')), `ws2 after the restart: chip ${JSON.stringify(c2)}, record ${wsRec(world, ws2).browserProfileId}, /whoami = ${jr3}; Partitions ${JSON.stringify(partDirs(world))}`);
    // ws3: a dangling record reads as the principal
    await selectWorkspace(b, 'e2e/bp400-3');
    await openBrowserPane(b);
    await typeUrl(b, P(3));
    await softWait(async () => (await tabs(b))[0]?.label.includes('Profiles fixture'), 20000, 'ws3 tab to load');
    const c3 = await chip(b), jr4 = await jarOf(b, PQ(3));
    clause('restore', 'dangling-profile-id-reads-as-the-principal', c3.id === MAIN_ID && jr4 === S.sid1 && partDirs(world).every((d) => d !== 'orchestra-profile-bp-ffffffffffff'), `ws3 records bp-ffffffffffff (no such profile): chip ${JSON.stringify(c3)}; /whoami = ${jr4}`);
    saveShot('restored-renderer.png', await b.cdp.shot());
    // a NEW sign-in, then SIGKILL a few seconds later: the cookie store must have been flushed on change
    await selectWorkspace(b, 'e2e/bp400-1');
    await typeUrl(b, `${BASE}/signin`);
    await softWait(async () => (await pageText(b, '/signin'))?.startsWith('signed-in'), 15000, 'sign-in page');
    S.sid2 = ((await pageText(b, '/signin')) ?? '').replace('signed-in ', '').trim();
    clause('restore', 'ctl/new-sign-in-differs', /^[0-9a-f]{16}$/.test(S.sid2) && S.sid2 !== S.sid1, `second sign-in sid ${S.sid2} ≠ first ${S.sid1}`);
    await typeUrl(b, P(1, '&w=3')); // leave /signin: restoring that URL would sign in AGAIN (every GET /signin mints a sid) and fake the oracle
    await softWait(async () => (await tabs(b))[0]?.tip?.includes('&w=3'), 15000, 'tab 1 off /signin');
    await sleep(4000); // > the 1.5 s change-flush, < Chromium's own 30 s timer
    await teardown(b, 'kill9'); b = null;

    // ────────────── boot 3 ──────────────
    b = await boot(world, 'boot3');
    await selectWorkspace(b, 'e2e/bp400-1');
    await openBrowserPane(b);
    await softWait(async () => (await viewTargets(b)).filter((t) => t.url.startsWith('http')).length >= 2, 25000, 'restored views');
    await sleep(2000);
    const jk = await jarOf(b, AQ(1));
    clause('restore', 'sign-in-made-seconds-before-a-sigkill-survives', jk === S.sid2, `after SIGKILL + restart /whoami = ${jk} (want the second sign-in ${S.sid2}; the first was ${S.sid1})`);
  }

  if (b) { await teardown(b, 'term'); b = null; }
  // ── flush: a sign-in made seconds before a SIGKILL survives (the cookie store is flushed on change, not on Chromium's 30 s timer) ──
  if (ARMS.has('flush')) {
    if (b) { await teardown(b, 'term'); b = null; }
    b = await boot(world, 'boot-flush');
    await selectWorkspace(b, 'e2e/bp400-1');
    await openBrowserPane(b);
    await chooseProfile(b, MAIN_ID);
    await typeUrl(b, `${BASE}/signin`);
    await softWait(async () => (await pageText(b, '/signin'))?.startsWith('signed-in'), 15000, 'sign-in page');
    const sidF = ((await pageText(b, '/signin')) ?? '').replace('signed-in ', '').trim();
    await typeUrl(b, P(1, '&f=1')); // leave /signin: restoring that URL would sign in AGAIN
    await softWait(async () => (await tabs(b))[0]?.tip?.includes('&f=1'), 15000, 'tab 1 off /signin');
    await sleep(9000); // > the 1.5 s change-flush with a wide margin for a loaded host, < Chromium's own 30 s timer
    await teardown(b, 'kill9'); b = null;
    b = await boot(world, 'boot-flush2');
    await selectWorkspace(b, 'e2e/bp400-1');
    await openBrowserPane(b);
    await softWait(async () => (await viewTargets(b)).some((t) => t.url.includes('&f=1')), 25000, 'the restored view');
    await sleep(1500);
    const jf = await jarOf(b, '/profiles.html?ws=1');
    clause('flush', 'sign-in-made-9s-before-a-sigkill-survives', /^[0-9a-f]{16}$/.test(sidF) && jf === sidF, `signed in as ${sidF}; SIGKILL 9 s later; after the restart /whoami = ${jf}`);
    await teardown(b, 'term'); b = null;
  }
  // ── session: a SESSION-cookie sign-in (no expiry) survives a restart in a profile; the workspace without one does not (OPS ruling) ──
  if (ARMS.has('session')) {
    if (b) { await teardown(b, 'term'); b = null; }
    b = await boot(world, 'boot-session');
    await selectWorkspace(b, 'e2e/bp400-1');
    await openBrowserPane(b);
    await chooseProfile(b, MAIN_ID);
    await typeUrl(b, P(1, '&signin=session'));
    await softWait(async () => /sid=sess/.test((await pageText(b, '&signin=session')) ?? ''), 15000, 'the session sign-in page');
    const sidS = (/sid=(sess[0-9a-f]+)/.exec((await pageText(b, '&signin=session')) ?? '') ?? [])[1];
    // promotion is debounced per cookie (250 ms after its last change) and re-reads the live cookie: poll (bounded) for it, then assert the value
    let expProfile = await sidExpiry(b, '&signin=session');
    await softWait(async () => { expProfile = await sidExpiry(b, '&signin=session'); return typeof expProfile === 'number'; }, 6000, 'the promoted expiry');
    const daysAhead = typeof expProfile === 'number' ? (expProfile - Date.now()) / 86400000 : null;
    // control: the SAME page + cookie in an EPHEMERAL workspace stays a true session cookie (expires = null) — so the promotion is what differs
    await selectWorkspace(b, 'e2e/bp400-2');
    await openBrowserPane(b);
    await chooseProfile(b, '');
    await typeUrl(b, P(2, '&signin=session'));
    await softWait(async () => /sid=sess/.test((await pageText(b, 'ws=2&signin=session')) ?? ''), 15000, 'ws2 session sign-in page');
    const expEph = await sidExpiry(b, 'ws=2&signin=session');
    clause('session', 'ctl/the-same-cookie-is-a-session-cookie-in-ephemeral-browsing', expEph === null, `ws2 (ephemeral) cookieStore sid.expires = ${JSON.stringify(expEph)} (null = session)`);
    clause('session', 'profile-session-cookie-gets-a-30-day-expiry', daysAhead !== null && daysAhead > 29 && daysAhead < 31, `ws1 (profile) cookieStore sid.expires = ${JSON.stringify(expProfile)} → ${daysAhead === null ? 'n/a' : daysAhead.toFixed(2)} days ahead (sid ${sidS})`);
    // leave the sign-in URLs: restoring `?signin=session` would run the page script again and mint a NEW session sid (fakes the oracle)
    await typeUrl(b, P(2));
    await softWait(async () => (await tabs(b))[0]?.label.includes('Profiles fixture') && !(await tabs(b))[0]?.tip?.includes('signin'), 15000, 'ws2 off the sign-in url');
    await selectWorkspace(b, 'e2e/bp400-1');
    await typeUrl(b, P(1, '&w=after'));
    await softWait(async () => (await tabs(b))[0]?.tip?.includes('&w=after'), 15000, 'ws1 off the sign-in url');
    await sleep(2500); // the change-flush
    await teardown(b, 'graceful'); b = null;
    b = await boot(world, 'boot-session2');
    await selectWorkspace(b, 'e2e/bp400-1');
    await openBrowserPane(b);
    await softWait(async () => (await viewTargets(b)).some((t) => t.url.includes('&w=after')), 25000, 'the restored view');
    await sleep(1500);
    const jS1 = await jarOf(b, '&w=after');
    clause('session', 'session-cookie-sign-in-survives-the-restart', !!sidS && jS1 === sidS, `after the restart /whoami = ${jS1} (signed in with the session cookie ${sidS})`);
    await selectWorkspace(b, 'e2e/bp400-2');
    await openBrowserPane(b);
    await softWait(async () => (await viewTargets(b)).some((t) => t.url.includes(PQ(2))), 25000, 'ws2 view');
    await sleep(1500);
    const jS2 = await jarOf(b, PQ(2));
    clause('session', 'workspace-without-the-profile-is-signed-out-after-the-restart', jS2 === 'anon', `ws2 /whoami = ${jS2}`);
    await teardown(b, 'term'); b = null;
  }
  // ── logout: a logout is never undone by the session-cookie promotion (seat-1 finding of #400: 12/200 resurrected at a logout 243-250 ms after the login) ──
  // ── rebuild (#400, seat-2 MAJOR): the agent's CLI session on a workspace keeps working — AND stays on its own page — after the human switches between the profil
  // principal and navigation éphémère (every tab is rebuilt in place: same ids, NEW webContents). Probe = `get url` (cheapest call needing the tab's CDP session); it
  // must answer the fixture page the agent was on, not an error and not a blank tab the daemon opened to recover. 10 cycles in ONE boot (the race is per-batch).
  if (ARMS.has('rebuild')) {
    if (b) { await teardown(b, 'term'); b = null; }
    b = await boot(world, 'boot-rebuild', { trace: true });
    const CYCLES = 10, PAGE = 'rb=1';
    const wsrec = { ...world.ws1 };
    await selectWorkspace(b, 'e2e/bp400-1'); await openBrowserPane(b);
    await typeUrl(b, P(1, `&${PAGE}`));
    await softWait(async () => (await tabs(b))[0]?.tip?.includes(PAGE), 15000, 'rebuild page');
    const show = (r) => `rc ${r.code} ${JSON.stringify(r.out.slice(0, 120))}`;
    const probe = () => { const r = browserCli(world, wsrec, ['get', 'url'], 30000); return { ...r, ok: r.code === 0 && r.out.includes(PAGE) }; };
    const wire = (mark) => appLog(world).slice(mark).split('\n').filter((l) => /proxy->client|client->proxy|seat\[|panel-change/.test(l) && !/Browser.getVersion|frameResized|executionContext|consoleAPI/.test(l)).map((l) => l.replace(/^.*?(cdp\[|seat\[)/, '$1').slice(0, 200));
    // TWO tabs (seat 1: a one-tab panel hid the half-built-list bug): the agent opens the second one through the real CLI, so the daemon holds sessions on both
    const second = browserCli(world, wsrec, ['tab', 'new', P(1, `&${PAGE}&second=1`)], 30000);
    await softWait(async () => (await tabs(b)).length >= 2, 15000, 'the second tab');
    await sleep(1500);
    const NT = (await tabs(b)).length; // 2 in a fresh world; more when `--arms restore,rebuild` restored tabs first
    const pre = probe();
    clause('rebuild', 'ctl/agent-session-connected-before-the-rebuilds', pre.ok && NT >= 2, `tab new → ${show(second)}; ${NT} tabs; get url before any rebuild → ${show(pre)} (the daemon holds sessions on the tabs)`);
    await chooseProfile(b, MAIN_ID);
    const loopMark = appLog(world).length;
    const att = [], det = [];
    for (let i = 1; i <= CYCLES; i++) {
      await chooseProfile(b, ''); const d = probe(); det.push(d); if (!d.ok) console.log(`  MEASURED [rebuild] detach #${i}: ${show(d)}`);
      await chooseProfile(b, MAIN_ID); const a = probe(); att.push(a); if (!a.ok) console.log(`  MEASURED [rebuild] attach #${i}: ${show(a)}`);
    }
    const bad = (xs) => xs.filter((x) => !x.ok).length;
    clause('rebuild', 'agent-commands-keep-working-after-a-profile-attach', bad(att) === 0, `${CYCLES - bad(att)}/${CYCLES} attach rebuilds answered \`get url\` with the fixture page; last: ${show(att.at(-1))}`);
    clause('rebuild', 'agent-commands-keep-working-after-a-profile-detach', bad(det) === 0, `${CYCLES - bad(det)}/${CYCLES} detach rebuilds answered \`get url\` with the fixture page; last: ${show(det.at(-1))}`);
    const wl = wire(loopMark);
    // every publish the panel made during the loop, as the proxy's diff read it: a rebuild must be `replaced` for EVERY tab, never a tab destroyed or created
    // read from the FULL log (not the display-trimmed `wl`); a line that does not parse is a finding, never a crash that aborts the whole rig
    const pcRaw = appLog(world).slice(loopMark).split('\n').filter((l) => l.includes('panel-change '));
    const pc = [], unparseable = [];
    for (const l of pcRaw) { try { pc.push(JSON.parse(l.slice(l.indexOf('panel-change ') + 13))); } catch { unparseable.push(l.slice(-80)); } }
    const badPc = pc.filter((x) => x.e.some((e) => /^(destroyed|created):/.test(e)) || x.t.length !== NT);
    clause('rebuild', 'a-rebuild-replaces-every-tab-and-never-destroys-or-creates-one', pc.length > 0 && badPc.length === 0 && unparseable.length === 0, `${pc.length} panel publishes during ${CYCLES * 2} rebuilds (${NT} tabs); ${badPc.length} showed a half-built tab list or a destroyed/created tab${badPc[0] ? `: ${JSON.stringify(badPc[0])}` : ''}${unparseable.length ? `; UNPARSEABLE trace lines: ${unparseable.length} (…${unparseable[0]})` : ''}`);
    const blanks = wl.filter((l) => /client->proxy .*"method":"Target\.createTarget"/.test(l)).length;
    const stale = wl.filter((l) => /proxy->client .*Session with given id not found/.test(l)).length;
    clause('rebuild', 'recovery-never-opens-a-blank-tab-nor-meets-a-dead-session', blanks === 0 && stale === 0, `over ${CYCLES * 2} rebuilds: Target.createTarget from the daemon ${blanks}×, "Session with given id not found" ${stale}×`);
    if (bad(att) + bad(det) + blanks + stale > 0) { console.log('  WIRE [rebuild] (first 60 lines of the loop)'); for (const l of wl.slice(0, 60)) console.log(`    ${l}`); }
    await teardown(b, 'term'); b = null;
  }

  if (ARMS.has('logout')) {
    if (b) { await teardown(b, 'term'); b = null; }
    b = await boot(world, 'boot-logout');
    /** Run the login→logout sweep on the page of the CURRENT workspace's first tab and read its verdict from the page. */
    const sweep = async (ws, query) => {
      await typeUrl(b, `${BASE}/profiles-logout.html?ws=${ws}&${query}`);
      let res = null;
      await softWait(async () => { const t = await pageText(b, `ws=${ws}&`); try { res = JSON.parse(t.trim()); return true; } catch { return false; } }, 60000, `sweep ${query} to finish`);
      return res;
    };
    await selectWorkspace(b, 'e2e/bp400-2'); await openBrowserPane(b); await chooseProfile(b, ''); // ws2 is EPHEMERAL: the control (no promotion in its session)
    const ctl = await sweep(2, 'n=300&lo=238&hi=258&spread=3000');
    await selectWorkspace(b, 'e2e/bp400-1'); await openBrowserPane(b); await chooseProfile(b, MAIN_ID);
    const prof = await sweep(1, 'n=400&lo=238&hi=258&spread=4000');
    const wide = await sweep(1, 'n=300&lo=225&hi=275&spread=3000');
    clause('logout', 'ctl/the-sweep-really-logged-in-and-out', !!ctl && !!prof && ctl.seen === ctl.n && prof.seen === prof.n && wide.seen === wide.n, `cookies visible right after each login: ephemeral ${ctl?.seen}/${ctl?.n}, profile ${prof?.seen}/${prof?.n}, wide ${wide?.seen}/${wide?.n}`);
    clause('logout', 'ctl/ephemeral-workspace-has-no-resurrection', ctl?.alive === 0, `ephemeral control (no promotion in its session): ${ctl?.alive}/${ctl?.n} alive after the logouts (band ${JSON.stringify(ctl?.band)})`);
    clause('logout', 'logout-is-never-undone-by-the-promotion', prof?.alive === 0 && wide?.alive === 0, `profile workspace, band 238-258 ms: ${prof?.alive}/${prof?.n} resurrected ${JSON.stringify(prof?.names)}; band 225-275 ms: ${wide?.alive}/${wide?.n} ${JSON.stringify(wide?.names)} (must be 0 — before the post-write reconciliation seat 1 measured 12/200 in the 243-250 band)`);
    // ── ROTATION (seat 1: the same read → write class): the cookie is rewritten at the same instants instead of deleted; the jar must end on the NEW value ──
    await selectWorkspace(b, 'e2e/bp400-2'); await openBrowserPane(b);
    const rctl = await sweep(2, 'n=300&lo=238&hi=258&spread=6000&mode=rotate');
    await selectWorkspace(b, 'e2e/bp400-1'); await openBrowserPane(b);
    const rprof = await sweep(1, 'n=400&lo=238&hi=258&spread=8000&mode=rotate');
    const rwide = await sweep(1, 'n=300&lo=225&hi=275&spread=6000&mode=rotate');
    clause('logout', 'ctl/the-rotation-sweep-really-wrote-both-values', !!rctl && !!rprof && !!rwide && rctl.seen === rctl.n && rprof.seen === rprof.n && rwide.seen === rwide.n && rctl.fresh === rctl.n, `first value visible right after each write: ephemeral ${rctl?.seen}/${rctl?.n}, profile ${rprof?.seen}/${rprof?.n}, wide ${rwide?.seen}/${rwide?.n}; ephemeral ends on the new value ${rctl?.fresh}/${rctl?.n} (missing ${rctl?.missing})`);
    clause('logout', 'ctl/ephemeral-workspace-has-no-stale-rotation', rctl?.stale === 0, `ephemeral control (no promotion in its session): ${rctl?.stale}/${rctl?.n} cookies ended on the PREVIOUS value`);
    clause('logout', 'rotation-ends-on-the-newest-value', rprof?.stale === 0 && rwide?.stale === 0 && rprof?.fresh === rprof?.n && rwide?.fresh === rwide?.n && rprof?.missing === 0 && rwide?.missing === 0, `profile workspace, band 238-258 ms: ${rprof?.stale}/${rprof?.n} ended on the previous value ${JSON.stringify(rprof?.staleNames)}, ${rprof?.fresh}/${rprof?.n} on the new; band 225-275 ms: ${rwide?.stale}/${rwide?.n} stale ${JSON.stringify(rwide?.staleNames)}, ${rwide?.fresh}/${rwide?.n} new, missing ${rprof?.missing}+${rwide?.missing} (must be 0 stale)`);
    await selectWorkspace(b, 'e2e/bp400-1');
    // the promotion still WORKS for a cookie that is NOT logged out (the fix did not turn it off)
    await typeUrl(b, P(1, '&signin=session&lg=1'));
    await softWait(async () => /sid=sess/.test((await pageText(b, '&lg=1')) ?? ''), 15000, 'a session sign-in on the profile');
    await sleep(900);
    const kept = await sidExpiry(b, '&lg=1');
    clause('logout', 'promotion-still-keeps-a-cookie-that-was-not-logged-out', typeof kept === 'number' && (kept - Date.now()) / 86400000 > 29, `sid.expires = ${JSON.stringify(kept)} → ${typeof kept === 'number' ? ((kept - Date.now()) / 86400000).toFixed(2) : 'n/a'} days ahead`);
    await teardown(b, 'term'); b = null;
  }

  // ── cdp: the agent's CLI against a SHARED profile (policy wired in the CDP proxy host) ──
  if (ARMS.has('cdp')) {
    if (b) { await teardown(b, 'term'); b = null; }
    b = await boot(world, 'boot-cdp', { trace: true });
    const shared = MAIN_ID;
    const ws1rec = { ...world.ws1 }, ws2rec = { ...world.ws2 };
    await selectWorkspace(b, 'e2e/bp400-1'); await openBrowserPane(b); await chooseProfile(b, shared);
    await typeUrl(b, `${BASE}/signin`);
    await softWait(async () => (await pageText(b, '/signin'))?.startsWith('signed-in'), 15000, 'ws1 sign-in');
    const sidC = ((await pageText(b, '/signin')) ?? '').replace('signed-in ', '').trim();
    await typeUrl(b, P(1, '&c=1'));
    await softWait(async () => (await tabs(b))[0]?.tip?.includes('&c=1'), 15000, 'ws1 page');
    await selectWorkspace(b, 'e2e/bp400-2'); await openBrowserPane(b); await chooseProfile(b, shared);
    await typeUrl(b, P(2, '&c=1'));
    await softWait(async () => (await tabs(b))[0]?.tip?.includes('&c=1'), 15000, 'ws2 page');
    const jarB0 = await jarOf(b, 'ws=2&c=1');
    clause('cdp', 'ctl/two-workspaces-share-the-signed-in-profile', /^[0-9a-f]{16}$/.test(sidC) && jarB0 === sidC, `ws1 signed in as ${sidC}; ws2 (same profile) /whoami = ${jarB0}`);
    await selectWorkspace(b, 'e2e/bp400-1');
    await sleep(800);

    // ctl: the CLI reaches THIS workspace's panel through the proxy (a refusal below must come from the policy, not from a dead chain)
    const mk = () => appLog(world).length;
    let m0 = mk();
    const snap = browserCli(world, ws1rec, ['get', 'url']);
    clause('cdp', 'ctl/cli-reaches-the-panel-through-the-proxy', snap.code === 0 && snap.out.includes('c=1'), `orchestra browser get url (ws1) → rc ${snap.code} ${JSON.stringify(snap.out.slice(0, 160))}`);

    m0 = mk();
    const get = browserCli(world, ws1rec, ['cookies', 'get']);
    const getMethods = debuggerMethodsSince(world, m0);
    results.push({ arm: 'cdp', clause: 'measured/cookies-get-methods', ok: true, detail: JSON.stringify({ rc: get.code, methods: getMethods, out: get.out.slice(0, 200) }) });
    console.log(`  MEASURED [cdp] \`cookies get\` on a profile workspace → rc ${get.code}; CDP methods ${JSON.stringify(getMethods.filter((m) => /ookie|Storage/.test(m)))}; out ${JSON.stringify(get.out.slice(0, 200))}`);
    clause('cdp', 'own-page-cookies-can-be-read-by-the-agent', get.code === 0 && get.out.includes('sid'), `cookies get → rc ${get.code}, shows the page's own sid: ${get.out.includes('sid')}`);

    m0 = mk();
    const clr = browserCli(world, ws1rec, ['cookies', 'clear']);
    const clrMethods = debuggerMethodsSince(world, m0);
    clause('cdp', 'cookies-clear-is-refused-for-a-profile-workspace', clr.code !== 0 && /shared with other workspaces/.test(clr.out), `cookies clear (ws1, profile) → rc ${clr.code} ${JSON.stringify(clr.out.slice(0, 260))}`);
    clause('cdp', 'refused-clear-never-reached-the-debugger', !clrMethods.some((m) => /clearBrowserCookies|Storage\.clearCookies|clearDataFor/.test(m)), `CDP methods sent to the debugger during the refused clear: ${JSON.stringify(clrMethods)}`);
    const jarA1 = await jarOf(b, PQ(1)); await selectWorkspace(b, 'e2e/bp400-2'); await sleep(600); const jarB1 = await jarOf(b, PQ(2));
    clause('cdp', 'the-other-workspace-stays-signed-in-after-the-refused-clear', jarA1 === sidC && jarB1 === sidC, `after the refused clear: ws1 /whoami = ${jarA1}, ws2 /whoami = ${jarB1} (signed in as ${sidC})`);
    await selectWorkspace(b, 'e2e/bp400-1'); await sleep(600);

    // review F2(b): `cookies get` (no `urls`) also returns every SUBFRAME's cookies — a page that embeds ANOTHER site is judged on that site too
    await typeUrl(b, `${BASE}/profiles-frame.html?c=3`);
    await softWait(async () => (await tabs(b))[0]?.tip?.includes('profiles-frame.html'), 15000, 'ws1 on the frame page');
    await softWait(async () => (await viewTargets(b)).some((t) => t.url.includes('frame=1')) || (await b.cdp.eval('1')) === 1, 8000, 'the iframe to load');
    await sleep(1500);
    // the reviewer's open question: does `framesInSubtree` cover an OUT-OF-PROCESS frame? Measure that the embedded site really IS one (a CDP `iframe` target), not a same-process frame.
    const allTargets = await (await fetch(`http://127.0.0.1:${b.port}/json/list`)).json();
    const oopif = allTargets.filter((t) => t.type === 'iframe' && /frame=1/.test(t.url));
    clause('cdp', 'ctl/the-embedded-site-is-an-out-of-process-frame', oopif.length >= 1, `CDP targets of type iframe for the embedded http://localhost frame: ${JSON.stringify(oopif.map((t) => [t.type, t.url]))} (all target types: ${JSON.stringify([...new Set(allTargets.map((t) => t.type))])})`);
    const frameGet = browserCli(world, ws1rec, ['cookies', 'get']);
    clause('cdp', 'cookies-get-refused-when-the-page-embeds-another-site', frameGet.code !== 0 && /an embedded frame included/.test(frameGet.out), `cookies get on a page embedding http://localhost (the page is on 127.0.0.1) → rc ${frameGet.code} ${JSON.stringify(frameGet.out.slice(0, 220))}`);
    await typeUrl(b, P(1, '&c=4'));
    await softWait(async () => (await tabs(b))[0]?.tip?.includes('&c=4'), 15000, 'ws1 back on a plain page');
    await sleep(800);
    const plainGet = browserCli(world, ws1rec, ['cookies', 'get']);
    clause('cdp', 'cookies-get-allowed-again-on-a-page-without-foreign-frames', plainGet.code === 0 && plainGet.out.includes('sid'), `cookies get on a plain page → rc ${plainGet.code} ${JSON.stringify(plainGet.out.slice(0, 120))}`);

    const other = `http://localhost:${BASE.split(':').pop()}/`; // a DIFFERENT site (host) than the tab's 127.0.0.1
    const cross = browserCli(world, ws1rec, ['cookies', 'set', 'planted', 'x', '--url', other]);
    clause('cdp', 'cookie-write-on-another-site-is-refused', cross.code !== 0 && /site other than the page you are on/.test(cross.out), `cookies set --url ${other} (page is on 127.0.0.1) → rc ${cross.code} ${JSON.stringify(cross.out.slice(0, 240))}`);
    const own = browserCli(world, ws1rec, ['cookies', 'set', 'mine', '1']);
    clause('cdp', 'cookie-write-on-the-pages-own-site-is-allowed', own.code === 0, `cookies set mine 1 (page url) → rc ${own.code} ${JSON.stringify(own.out.slice(0, 160))}`);

    // the EPHEMERAL control: ws2 detached; its agent may clear its own jar, and the shared profile is untouched by it
    await selectWorkspace(b, 'e2e/bp400-2'); await chooseProfile(b, '');
    await typeUrl(b, `${BASE}/signin`);
    await softWait(async () => (await pageText(b, '/signin'))?.startsWith('signed-in'), 15000, 'ws2 ephemeral sign-in');
    const ephClr = browserCli(world, ws2rec, ['cookies', 'clear']);
    await sleep(500);
    const jarEph = await jarOf(b, '/signin');
    clause('cdp', 'ephemeral-workspace-may-clear-its-own-jar', ephClr.code === 0 && jarEph === 'anon', `cookies clear (ws2, ephemeral) → rc ${ephClr.code} ${JSON.stringify(ephClr.out.slice(0, 120))}; its /whoami afterwards = ${jarEph}`);
    await selectWorkspace(b, 'e2e/bp400-1'); await sleep(600);
    clause('cdp', 'ephemeral-clear-did-not-touch-the-shared-profile', (await jarOf(b, PQ(1))) === sidC, `ws1 (profile) /whoami after ws2's ephemeral clear = ${await jarOf(b, PQ(1))} (signed in as ${sidC})`);
    await teardown(b, 'term'); b = null;
  }
} catch (e) {
  clause('rig', 'rig/completed', false, `ABORTED: ${e.stack || e}`);
  if (b) { try { await teardown(b, 'term'); } catch {} }
} finally {
  try { siteProc?.kill(); } catch {}
}

const after = liveCanary();
const same = JSON.stringify(before) === JSON.stringify(after);
clause('rig', 'ctl/live-claude-dirs-untouched', same, `${Object.keys(before).length} live ~/.claude* dirs, symlink-set + mcpServers hashes ${same ? 'identical before/after' : 'CHANGED: ' + JSON.stringify({ before, after })}`);

console.log('\n== shots (md5) ==');
for (const s of shots) console.log(`  ${s.md5}  ${s.file}`);
fs.writeFileSync(path.join(OUT, `${LABEL}-result.json`), JSON.stringify({ app: APP_DIR, label: LABEL, results, shots }, null, 2));
const red = results.filter((c) => !c.ok);
console.log(`\nVERDICT: ${red.length ? `RED: ${red.map((c) => `[${c.arm}] ${c.clause}`).join('; ')}` : `ALL GREEN: ${results.length} clauses`}`);
process.exit(red.length ? 1 : 0);
