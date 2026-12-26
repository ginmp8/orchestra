#!/usr/bin/env node
// #1159 — the Electron update, one test per acceptance criterion:  pnpm run test:electron-upgrade [-- --app <dir>/orchestra] [--old <dir>/orchestra] [--base <scratch>]
// The PREVIOUS release (v0.5.495, Electron 33) writes a store, a bus, a profil navigateur sign-in, encrypted secrets and starts a keeper; this tree's PACKAGED app then opens
// the SAME data. Real keepers and `claude` CLI against a local fake API, a private gnome-keyring, inside the contained sway rig (the human's runtime dir hidden).
import '../lib/rig-supervise.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { initBase, preflight, startApi, makeRig, launchApp, cdpConnect, census, kindOf, teardown, startBusReader, say, sleep, REAL_HOME, git } from '../pause-canary/lib.mjs';
import { fleetSpec } from '../pause-canary/ids.mjs';
import { privateRuntimeDir } from '../lib/rig-runtime.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : d; };
const BASE = path.resolve(opt('base', path.join(REAL_HOME, '.cache', 'eu')));

/** The latest stable Electron when the work of #1159 started (2026-12-25). */
const TARGET_ELECTRON = '45.8.2';
/** The previous release: the AppImage a user upgrades FROM, pinned by its published digest. */
const PREV = {
  tag: 'v0.5.495', electron: '33.4.11',
  x64: ['Orchestra-x64.AppImage', '08659efe4f61586824a24eeafa1b9155bf2f72487931c70b220516d0975b5b5a'],
  arm64: ['Orchestra-arm64.AppImage', 'ee640128d300a1136129f2080ea5456d5f342f1697b86fe550e8b1241b44e8ed'],
};

// ───────────────────────────── outer: build the new packaged app, fetch the previous one, re-enter inside the contained rig ─────────────────────────────
function sh(cmd, args, o = {}) {
  const r = spawnSync(cmd, args, { cwd: REPO, encoding: 'utf8', maxBuffer: 64 << 20, ...o });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} → ${r.status}: ${`${r.stdout}${r.stderr}`.slice(-800)}`);
  return r.stdout;
}

function buildNewApp() {
  if (opt('app')) return path.resolve(opt('app'));
  say('building the PACKAGED app of this tree …');
  for (const d of ['dist', 'dist-electron', 'release']) fs.rmSync(path.join(REPO, d), { recursive: true, force: true });
  for (const [c, a] of [['pnpm', ['run', 'build:bus-abi']], ['pnpm', ['run', 'fetch:agent-browser']], ['pnpm', ['run', 'build:bundles']], ['npx', ['electron-builder', '--linux', 'dir', '--publish', 'never']]]) sh(c, a);
  const unpacked = fs.readdirSync(path.join(REPO, 'release')).find((d) => /-unpacked$/.test(d));
  assert.ok(unpacked, 'electron-builder produced no *-unpacked dir');
  const dir = path.join(BASE, 'new');
  fs.rmSync(dir, { recursive: true, force: true });
  sh('cp', ['-a', '--reflink=auto', path.join(REPO, 'release', unpacked), dir]);
  return path.join(dir, 'orchestra');
}

async function fetchPreviousApp() {
  if (opt('old')) return path.resolve(opt('old'));
  const [name, sha] = PREV[process.arch];
  const dir = path.join(BASE, `prev-${sha.slice(0, 12)}`);
  const bin = path.join(dir, 'squashfs-root', 'orchestra');
  if (fs.existsSync(bin)) return bin;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  say(`downloading ${name} of ${PREV.tag} …`);
  const res = await fetch(`https://github.com/lcsmas/orchestra/releases/download/${PREV.tag}/${name}`);
  assert.equal(res.status, 200, `download ${name}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), sha, `${name} is not the published ${PREV.tag}`);
  fs.writeFileSync(file, bytes, { mode: 0o755 });
  sh(file, ['--appimage-extract'], { cwd: dir });
  fs.rmSync(file);
  return bin;
}

if (!process.env.RIG_DIR) {
  fs.mkdirSync(path.join(BASE, 'rigs'), { recursive: true });
  fs.mkdirSync(path.join(BASE, 'pin-cfg'), { recursive: true });
  const claudeBin = [path.join(REAL_HOME, '.local/bin/claude'), ...String(process.env.PATH ?? '').split(':').map((d) => path.join(d, 'claude'))].find((c) => fs.existsSync(c));
  assert.ok(claudeBin, 'VOID: no `claude` CLI on PATH');
  const appBin = buildNewApp();
  const oldBin = await fetchPreviousApp();
  const child = spawn('bash', [path.join(REPO, 'scripts', 'e2e-contained-rig.sh'), process.execPath, '--no-warnings', '--experimental-strip-types', fileURLToPath(import.meta.url), '--app', appBin, '--old', oldBin, '--claude', claudeBin, '--base', BASE],
    { cwd: REPO, env: { PATH: process.env.PATH, HOME: REAL_HOME, E2E_RIG_BASE: path.join(BASE, 'rigs'), CLAUDE_CONFIG_DIR_PIN: path.join(BASE, 'pin-cfg'), RIG_HIDE_REAL_RUNTIME: '1' }, stdio: 'inherit' });
  child.on('close', (c) => process.exit(c ?? 1));
} else {
  declare();
}

// ───────────────────────────── inner: the previous app writes, the new app reads ─────────────────────────────
function declare() {
  const NEW_BIN = opt('app'), OLD_BIN = opt('old'), CLAUDE = opt('claude');
  const W = {}; // what the previous version wrote + the live handles of the new one
  const waitFor = async (f, what, ms = 90000) => { const t0 = Date.now(); for (;;) { let v, err; try { v = await f(); } catch (e) { err = e; } if (v) return v; if (Date.now() - t0 > ms) throw new Error(`timeout: ${what}${err ? ` (last error: ${err.message})` : ''}`); await sleep(250); } };
  const api = (app, call) => app.cdp.eval(`window.orchestra.${call}`);
  const j = JSON.stringify;

  // ── a private session bus + gnome-keyring: the only way both versions can seal and unseal a secret without touching the human's keyring ──
  function startKeyring() {
    const dir = path.join(process.env.RIG_DIR, 'kr');
    const [run, data, svc, home] = ['run', 'data', 'svc', 'home'].map((n) => { const d = path.join(dir, n); fs.mkdirSync(d, { recursive: true, mode: 0o700 }); return d; });
    const address = `unix:path=${path.join(dir, 'bus')}`;
    const conf = path.join(dir, 'session.conf');
    fs.writeFileSync(conf, `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><keep_umask/><listen>${address}</listen><auth>EXTERNAL</auth><servicedir>${svc}</servicedir>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>\n`);
    const env = { PATH: '/usr/bin:/bin', HOME: home, XDG_RUNTIME_DIR: run, XDG_DATA_HOME: data, LANG: 'C.UTF-8' };
    const bus = spawn('dbus-run-session', [`--config-file=${conf}`, '--', 'sleep', '3600'], { env, stdio: 'ignore', detached: true });
    for (let i = 0; i < 100 && !fs.existsSync(path.join(dir, 'bus')); i++) spawnSync('sleep', ['0.1']);
    const toolEnv = { ...env, DBUS_SESSION_BUS_ADDRESS: address };
    const unlock = spawnSync('gnome-keyring-daemon', ['--login', '--components=secrets'], { env: toolEnv, input: 'rigpw', encoding: 'utf8', timeout: 15000 });
    assert.equal(unlock.status, 0, `gnome-keyring-daemon --login: ${unlock.stderr}`);
    const start = spawnSync('gnome-keyring-daemon', ['--start', '--components=secrets'], { env: toolEnv, encoding: 'utf8', timeout: 15000 });
    assert.equal(start.status, 0, `gnome-keyring-daemon --start: ${start.stderr}`);
    // the Safe Storage item(s): what a new version must leave as it was. read with `secret-tool` (libsecret-tools).
    const items = () => {
      const r = spawnSync('secret-tool', ['search', '--all', '--unlock', 'xdg:schema', 'chrome_libsecret_os_crypt_password_v2'], { env: toolEnv, encoding: 'utf8', timeout: 15000 });
      if (r.error) return null;
      const lines = `${r.stdout}\n${r.stderr}`.split('\n').filter((l) => /^(secret|created|modified|attribute\.application) = /.test(l)).sort();
      return lines.length ? lines.map((l) => (l.startsWith('secret') ? `secret = sha256:${crypto.createHash('sha256').update(l).digest('hex').slice(0, 12)}` : l)) : null;
    };
    return { items, appEnv: { DBUS_SESSION_BUS_ADDRESS: address, ORCHESTRA_KEYRING: 'probe', XDG_DATA_HOME: data }, stop: () => { try { process.kill(-bus.pid, 'SIGKILL'); } catch { /* gone */ } } };
  }

  // ── the fixture site: a sign-in (persistent + session cookie), a page that refuses Chromium below 140, and what each request carried ──
  function startSite() {
    const seen = [];
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x'), ua = String(req.headers['user-agent'] ?? ''), cookie = String(req.headers.cookie ?? '');
      seen.push({ path: u.pathname, tag: u.searchParams.get('t') ?? '', ua, cookie });
      const page = (status, title, headers = {}) => { res.writeHead(status, { 'content-type': 'text/html', ...headers }); res.end(`<!doctype html><title>${title}</title><p>${title}</p>`); };
      if (u.pathname === '/login') return page(200, 'logged-in', { 'set-cookie': ['sid=fixture-persist; Max-Age=86400; Path=/', 'tab=fixture-session; Path=/'] });
      if (u.pathname === '/whoami') return page(200, /sid=fixture-persist/.test(cookie) && /tab=fixture-session/.test(cookie) ? 'signed-in' : 'signed-out');
      if (u.pathname === '/chrome140') { const major = Number(/Chrome\/(\d+)/.exec(ua)?.[1] ?? 0); return major >= 140 ? page(200, 'welcome') : page(403, 'unsupported-browser'); }
      return page(200, 'ok');
    });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, seen, stop: () => { server.closeAllConnections(); server.close(); } })));
  }

  const logText = () => ['logs/orchestra.log', 'userData/logs/orchestra.log'].map((f) => { try { return fs.readFileSync(path.join(W.rig.H, f), 'utf8'); } catch { return ''; } }).join('\n');
  const ofKind = (kind) => census(W.rig).filter((p) => kindOf(p) === kind).map((p) => `${p.pid}@${p.startTicks}`).sort();
  // Chromium rewrites its own /proc environ, so the census cannot see the app or its daemon: the daemon is who holds host.lock.
  const alive = (pid) => { try { return !/\) Z /.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; } };
  const hostPid = () => { try { const { pid } = JSON.parse(fs.readFileSync(path.join(W.rig.H, 'host.lock'), 'utf8')); return alive(pid) ? pid : null; } catch { return null; } };
  const kill = (pid, sig = 'SIGTERM') => { if (pid) try { process.kill(pid, sig); } catch { /* gone */ } };
  /** Navigate the panel as the human (URL bar IPC) and wait for the fixture to get the request; returns that request. */
  async function panel(app, wsId, route) {
    const tag = crypto.randomUUID().slice(0, 8);
    await api(app, `browserShow(${j(wsId)})`);
    await api(app, `browserNavigate(${j(wsId)}, ${j(`${W.site.url}${route}?t=${tag}`)})`);
    const req = await waitFor(() => W.site.seen.find((r) => r.tag === tag), `the panel to request ${route}`, 30000);
    const title = await waitFor(async () => { const s = await api(app, `browserState(${j(wsId)})`); return s?.url?.includes(tag) && s.title ? s.title : null; }, `the title of ${route}`, 30000);
    return { ...req, title };
  }
  /** The `orchestra` command agents run: the shim the running version installed in the rig home. */
  const orchestra = (app, who, args) => new Promise((res) => {
    const env = { ...app.baseEnv, ORCHESTRA_WS_ID: who, ORCHESTRA_RUN_ID: W.parent };
    const p = spawn(path.join(W.rig.H, 'bin', 'orchestra'), args, { cwd: W.rig.H, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), 60000);
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code, signal) => { clearTimeout(t); res({ code, out, err: `${err}${signal ? ` [${signal}]` : ''}` }); });
  });
  /** Send a prompt as the human and return the fake API request that carried it. */
  async function prompt(app, wsId, mark) {
    await api(app, `agentSdkSend(${j(wsId)}, ${j(mark)})`);
    return waitFor(() => W.asked.find((r) => r.text.includes(mark)), `the model request of ${mark}`, 120000); // not `requests[].last`: the CLI ends every request with its own system message
  }

  before(async () => {
    initBase(BASE);
    preflight();
    privateRuntimeDir(); // throws outside the contained rig
    W.keyring = startKeyring();
    W.site = await startSite();
    W.asked = [];
    W.fake = await startApi({ decide: ({ messages, cred }) => { W.asked.push({ cred, text: JSON.stringify(messages) }); return { text: 'ok' }; } });
    const spec = fleetSpec(2, undefined, { shape: 'plain' });
    const rig = await makeRig({ label: 'up', spec, apiUrl: W.fake.url, appBin: OLD_BIN, claudeBin: CLAUDE });
    W.rig = rig;
    [W.w1, W.w2] = spec.workers.map((w) => w.id);
    W.parent = spec.ops;
    const storeFile = path.join(rig.H, 'userData', 'orchestra', 'store.json');
    const store = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
    store.repos = [{ path: rig.repo, name: 'repo', defaultBranch: 'master' }];
    store.workspaces.find((w) => w.id === W.w2).accountId = rig.acctB.id; // w2 authenticates with the API key the previous version seals
    fs.writeFileSync(storeFile, JSON.stringify(store, null, 2));

    // ── the PREVIOUS version writes ──
    const old = await launchApp(rig, { extraEnv: W.keyring.appEnv });
    await waitFor(() => new RegExp(`electron=${PREV.electron.replaceAll('.', '\\.')}`).test(logText()), 'the previous version to start');
    W.apiKey = `sk-ant-api03-upgrade-${crypto.randomUUID()}`;
    await waitFor(async () => (await api(old, 'listWorkspaces()')).length === 3, 'the 3 workspaces in the previous version');
    await api(old, `saveLinearKey(${j(`lin_api_upgrade_${crypto.randomUUID().slice(0, 8)}`)})`);
    await api(old, `saveAccountApiKey(${j(rig.acctB.id)}, ${j(W.apiKey)})`);
    await api(old, `saveAccountBaseUrl(${j(rig.acctB.id)}, ${j(W.fake.url)})`);
    // w1 carries the profil principal (#1160): the one profil navigateur a workspace of the previous version signs into
    await panel(old, W.w1, '/login');
    W.profileId = (await api(old, 'browserProfiles()')).sort((x, y) => x.createdAt - y.createdAt)[0]?.id;
    assert.ok(W.profileId, 'the profil principal of the previous version is listed');
    W.oldWhoami = await panel(old, W.w1, '/whoami');
    W.oldRefused = await panel(old, W.w1, '/chrome140');
    await prompt(old, W.w1, 'UPGRADE-W1-OLD');
    W.oldKeyed = await prompt(old, W.w2, 'UPGRADE-W2-OLD');
    W.mail = `upgrade mail ${crypto.randomUUID().slice(0, 8)}`;
    const sent = await orchestra(old, W.parent, ['bus', 'send', '--type', 'status', '--to', W.w1, W.mail]);
    assert.equal(sent.code, 0, `bus send by the previous version: ${sent.err}`);
    W.oldKeepers = await waitFor(() => { const k = ofKind('keeper'); return k.length >= 2 ? k : null; }, 'two keepers of the previous version');
    W.oldClaudes = ofKind('claude');
    W.oldSecrets = JSON.parse(fs.readFileSync(path.join(rig.H, 'userData', 'orchestra', 'secrets.json'), 'utf8'));

    // quit the previous app and stop its daemon (an update restarts it); the keepers live on
    old.cdp.close();
    const oldDaemon = hostPid();
    assert.ok(oldDaemon && oldDaemon !== old.app.pid, 'the previous version ran a daemon');
    kill(old.app.pid);
    kill(oldDaemon);
    await waitFor(() => !alive(old.app.pid) && !alive(oldDaemon), 'the previous app and daemon to stop', 60000);
    // w2's session ends here, so the new version starts a fresh one and has to unseal the key itself
    const w2Cli = census(rig).find((p) => kindOf(p) === 'claude' && p.cwd === rig.wt('w2'));
    assert.ok(w2Cli, 'the CLI of w2');
    const w2Keeper = census(rig).find((p) => p.pid === w2Cli.ppid && kindOf(p) === 'keeper');
    assert.ok(w2Keeper, 'the keeper of w2');
    for (const p of [w2Cli, w2Keeper]) { try { process.kill(p.pid, 'SIGKILL'); } catch { /* gone */ } }
    await waitFor(() => !census(rig).some((p) => p.pid === w2Cli.pid || p.pid === w2Keeper.pid), 'the session of w2 to end', 30000);
    W.oldKeepers = W.oldKeepers.filter((id) => id !== `${w2Keeper.pid}@${w2Keeper.startTicks}`);
    W.betweenKeepers = ofKind('keeper');

    // ── the NEW version opens the same data ──
    W.itemsBefore = W.keyring.items();
    W.app = await launchApp({ ...rig, appBin: NEW_BIN }, { extraEnv: W.keyring.appEnv });
    await waitFor(() => new RegExp(`electron=${TARGET_ELECTRON.replaceAll('.', '\\.')}`).test(logText()), 'the new version to start');
    await waitFor(async () => (await api(W.app, 'listWorkspaces()')).length === 3, 'the 3 workspaces in the new version');
    assert.equal(fs.readlinkSync(`/proc/${hostPid()}/exe`), fs.realpathSync(NEW_BIN), 'the daemon is the new version');
  }, { timeout: 600000 });

  after(async () => {
    if (W.rig) {
      const daemon = hostPid();
      const left = await teardown(W.rig, W.app?.app);
      kill(daemon); await sleep(1500); kill(daemon && alive(daemon) ? daemon : null, 'SIGKILL');
      if (left.length) say(`left running: ${left.map((p) => p.cmd.slice(0, 80)).join(' | ')}`);
    }
    W.fake?.stop(); W.site?.stop(); W.keyring?.stop();
  }, { timeout: 120000 });

  test('1 the packaged app runs the latest stable Electron and the panel user agent names its Chromium, with no Electron or Orchestra token', async () => {
    const versions = JSON.parse(spawnSync(NEW_BIN, ['-e', 'process.stdout.write(JSON.stringify(process.versions))'], { env: { ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8' }).stdout);
    assert.equal(versions.electron, TARGET_ELECTRON);
    assert.equal(JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8')).devDependencies.electron, TARGET_ELECTRON);
    const { ua } = await panel(W.app, W.w1, '/ua');
    assert.match(ua, new RegExp(`Chrome/${versions.chrome.split('.')[0]}\\.`), ua);
    assert.doesNotMatch(ua, /Electron|Orchestra/i);
  });

  test('2 native modules load in the packaged app: the bus opens and a terminal runs a command', async () => {
    assert.ok(fs.readFileSync(path.join(W.rig.H, 'bin', 'orchestra'), 'utf8').includes(NEW_BIN), 'the new version installed its own command');
    const check = await orchestra(W.app, W.w1, ['bus', 'check']);
    assert.equal(check.code, 0, check.err);
    assert.match(check.out, new RegExp(W.mail), 'the CLI of the new binary reads the bus (better-sqlite3)');
    await W.app.cdp.eval(`(window.__pty = '', window.orchestra.onPtyData((id, data) => { if (id.startsWith('account-login:')) window.__pty += data; }), true)`);
    await api(W.app, `accountLoginStart(${j(W.rig.acctB.id)}, 80, 24)`);
    await waitFor(async () => (await W.app.cdp.eval('window.__pty')).length > 0, 'the login terminal to print something (node-pty)', 30000);
    await api(W.app, `accountLoginStop(${j(W.rig.acctB.id)})`);
  });

  test('3 the store, bus and profil navigateur written by the previous version open unchanged: sign-in valid, earlier secrets decrypt', async () => {
    const ids = (await api(W.app, 'listWorkspaces()')).map((w) => w.id).sort();
    assert.deepEqual(ids, [W.parent, W.w1, W.w2].sort(), 'store');
    const reader = startBusReader(W.rig, REPO);
    try { assert.ok((await reader.q('SELECT COUNT(*) AS n FROM messages WHERE body = ?', W.mail))?.[0]?.n === 1, 'the message of the previous version is on the bus'); } finally { reader.close(); }
    assert.ok((await api(W.app, 'browserProfiles()')).some((p) => p.id === W.profileId), 'the profil navigateur is listed');
    assert.equal(W.oldWhoami.title, 'signed-in', 'control: the previous version was signed in');
    const now = await panel(W.app, W.w1, '/whoami');
    assert.equal(now.title, 'signed-in', `the persistent and the session cookie still travel: ${now.cookie}`);
    assert.ok(W.itemsBefore?.length, '`secret-tool` (libsecret-tools) sees the keyring item the previous version wrote');
    assert.deepEqual(W.keyring.items(), W.itemsBefore, 'the new version left the keyring item of the previous one as it was');
    assert.equal(W.oldSecrets.accountApiKeys?.[W.rig.acctB.id]?.enc, true, 'control: the previous version sealed the key with the keyring, not in clear');
    assert.equal(W.oldKeyed.cred, W.apiKey, 'control: the previous version used the key');
    assert.equal(await api(W.app, 'getLinearKeySource()'), 'stored');
    const keyed = await prompt(W.app, W.w2, 'UPGRADE-W2-NEW');
    assert.equal(keyed.cred, W.apiKey, 'the key sealed by the previous version decrypts in the new one');
  });

  test('4 a keeper started by the previous version is re-attached by the new one, with the same process', async () => {
    const mine = (list) => list.filter((id) => W.oldKeepers.includes(id));
    assert.ok(W.oldKeepers.length >= 1, 'the keeper of w1');
    assert.deepEqual(mine(W.betweenKeepers), W.oldKeepers, 'control: it outlived the previous app and daemon');
    const before = census(W.rig).filter((p) => kindOf(p) === 'claude' && p.cwd === W.rig.wt('w1')).map((p) => `${p.pid}@${p.startTicks}`);
    assert.equal(before.length, 1, 'one CLI for w1');
    await prompt(W.app, W.w1, 'UPGRADE-W1-NEW');
    const after = census(W.rig).filter((p) => kindOf(p) === 'claude' && p.cwd === W.rig.wt('w1')).map((p) => `${p.pid}@${p.startTicks}`);
    assert.deepEqual(after, before, 'the prompt went to the SAME CLI process');
    assert.ok(W.oldClaudes.includes(before[0]), 'the process the previous version started');
  });

  test('5 the cookie-encryption fuse of the shipped binary stays off and the release check proves it', async () => {
    const { readFuseWireFile, cookieFuseOffset } = require('../lib/fuse-wire.cjs');
    assert.equal(readFuseWireFile(NEW_BIN).fuses?.EnableCookieEncryption, 'disabled');
    // run as electron-builder runs it: pnpm's hoisted modules on NODE_PATH (it needs @electron/asar)
    const afterPack = (ctx) => spawnSync(process.execPath, ['-e', 'require(process.argv[1]).default(JSON.parse(process.argv[2])).catch((e) => { console.error(e.message); process.exit(1) })', path.join(REPO, 'scripts', 'after-pack-check.cjs'), JSON.stringify(ctx)],
      { cwd: REPO, encoding: 'utf8', timeout: 120000, env: { ...process.env, NODE_PATH: path.join(REPO, 'node_modules', '.pnpm', 'node_modules') } });
    const context = (appOutDir) => ({ appOutDir, electronPlatformName: 'linux', arch: process.arch === 'arm64' ? 3 : 1, packager: { executableName: 'orchestra', config: {} } });
    const shipped = afterPack(context(path.dirname(NEW_BIN))); // the release check passes on the shipped build …
    assert.equal(shipped.status, 0, shipped.stderr);
    assert.match(shipped.stdout, /EnableCookieEncryption disabled/);
    const flipped = path.join(process.env.RIG_DIR, 'fuse-on');
    sh('cp', ['-a', '--reflink=auto', path.dirname(NEW_BIN), flipped]);
    const bytes = fs.readFileSync(path.join(flipped, 'orchestra'));
    bytes[cookieFuseOffset(bytes)] = 0x31;
    fs.writeFileSync(path.join(flipped, 'orchestra'), bytes);
    const refused = afterPack(context(flipped)); // … and fails the pack when it does not hold
    assert.equal(refused.status, 1, refused.stdout);
    assert.match(refused.stderr, /EnableCookieEncryption is enabled/);
  });

  test('6 a fixture page that refuses Chromium below 140 opens in the panel', async () => {
    assert.equal(W.oldRefused.title, 'unsupported-browser', `control: the previous version was refused (${W.oldRefused.ua})`);
    assert.equal((await panel(W.app, W.w1, '/chrome140')).title, 'welcome');
  });

  test('7 every statement of an Electron 33 behaviour is confirmed on the new version or corrected', async () => {
    // (a) the statements the comments and docs now make, measured on the pinned Electron (bare binary, no product code)
    const electron = path.join(REPO, 'node_modules', 'electron', 'dist', 'electron');
    const dir = path.join(process.env.RIG_DIR, 'probe');
    fs.mkdirSync(dir, { recursive: true });
    const probe = (scen) => new Promise((resolve) => {
      const env = { PATH: '/usr/bin:/bin', HOME: dir, XDG_RUNTIME_DIR: privateRuntimeDir(), WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY, SWAYSOCK: process.env.SWAYSOCK, XDG_SESSION_TYPE: 'wayland', PROBE_SCEN: scen, PROBE_DIR: dir, PROBE_PORT: '47831' };
      const p = spawn(electron, [path.join(REPO, 'scripts', 'electron-behaviour', 'main.cjs'), '--ozone-platform=wayland'], { env, stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      p.stdout.on('data', (d) => { out += d; });
      p.on('close', () => { const line = out.split('\n').find((l) => l.startsWith('PROBE ')); resolve(line ? JSON.parse(line.slice(6)) : { error: `no PROBE line from ${scen}` }); });
    });
    const platform = await probe('platform');
    assert.equal(platform.versions?.electron, TARGET_ELECTRON, platform.error);
    assert.equal(platform.viewGetVisible, 'function');
    assert.equal(platform.dbusAddress, 'disabled:', 'with no session bus Electron writes `disabled:` (linux-keyring.ts)');
    const written = await probe('cookies-write');
    const read = await probe('cookies-read');
    assert.ok(written.all.some((c) => c.name === 'sess' && c.session), written.error);
    assert.deepEqual(read.names.filter((n) => n !== 'chips'), ['kept'], 'a session cookie is still dropped at quit (persistSignIns stays)');
    assert.deepEqual(read.db, ['Cookies']);
    assert.equal(read.plaintextOnDisk, true);
    const popups = await probe('popups');
    const given = popups.given?.[0];
    assert.equal(given?.guestType, 'object', popups.error);
    for (const k of ['fullscreen', 'kiosk', 'resizable', 'popup']) assert.ok(!given.keys.includes(k), `Electron drops ${k}`);
    assert.ok(given.alwaysOnTop === true && given.frame === false && given.closable === false, 'the page still passes these: the popup factory stays');
    assert.notEqual(popups.resize.afterDefault, popups.resize.before, 'window.resizeTo is applied by default');
    assert.equal(popups.resize.afterVeto, popups.resize.afterDefault, 'and vetoed by content-bounds-updated');
    assert.equal((await probe('dead-view')).viewWebContents, 'undefined');
    const un = await probe('uncomposited');
    assert.deepEqual([un.neverAttached?.capturePage, un.detachedAfterShown?.capturePage], ['0x0', 'hangs'], `no frame from an uncomposited view (${JSON.stringify(un)})`);
    for (const v of [un.neverAttached, un.detachedAfterShown]) assert.deepEqual([v.screenshot, v.press, v.insert, v.wheel], ['hangs', 'settles', 'settles', 'hangs']);
    const mv3 = (await probe('mv3-extension')).reply;
    assert.deepEqual([mv3?.sw, mv3?.action, mv3?.offscreen, mv3?.privacy, mv3?.windows], [true, 'object', 'object', 'undefined', 'undefined'], 'the MV3 APIs a password manager still misses');
    const hidden = await probe('hidden-tab');
    for (const r of [...(hidden.displayed ?? []), ...(hidden.undisplayed ?? []), hidden.undisplayedNewTab]) assert.deepEqual([r?.capture, r?.clicks, r?.scrolled, r?.afterFlip <= 2], ['fresh', 1, true, true], `a hidden tab is driven, displayed or not, and the flip alone throttles it again: no sway verdict, no « unpin » (${JSON.stringify(hidden)})`);
    const nav = await probe('nav-rethrottle');
    for (const [k, runs] of Object.entries(nav)) if (Array.isArray(runs)) for (const r of runs) assert.equal(r.after > 3, k.endsWith('at-start'), `a navigated hidden page stays unthrottled unless throttling is re-applied at commit (${k}: ${JSON.stringify(r)})`);
    assert.ok(Object.keys(nav).filter((k) => k.endsWith('-at-commit')).length === 2, nav.error);
    const emu = await probe('detach-overrides');
    const seen = ({ spinMs, ...rest }) => rest; // spinMs is a timing: only the throttle check reads it
    assert.deepEqual([emu.overridden?.width, emu.overridden?.ua, emu.overridden?.focus, emu.overridden?.cspBypassed, emu.offline, emu.scriptsDisabled], [333, true, true, true, true, true], `control: the overrides applied (${JSON.stringify(emu)})`);
    assert.ok(emu.overridden.spinMs > 2 * emu.clean.spinMs, 'control: the CPU throttle applied');
    assert.deepEqual([emu.clean?.worker, emu.overridden?.worker], ['worker', 'network'], 'control: the service worker was bypassed');
    assert.deepEqual(seen(emu.left), seen(emu.clean), 'detach() drops every override, so no reset is written');
    assert.ok(emu.left.spinMs < 2 * emu.clean.spinMs && emu.uaRestored, `the throttle and the user agent are dropped too (${JSON.stringify(emu)})`);

    // (b) no statement about Electron 33 is left without saying what 45 does
    const hits = sh('git', ['grep', '-nE', 'Electron[ -]?33|33\\.4\\.11', '--', 'src', 'scripts', 'docs', 'README.md', 'CLAUDE.md', '.claude', ':!docs/evidence', ':!docs/research', ':!scripts/electron-upgrade', ':!src/shared/naming-migration-script.test.ts']).split('\n').filter(Boolean);
    const stale = hits.filter((h) => {
      const [file, line] = h.split(':');
      const lines = fs.readFileSync(path.join(REPO, file), 'utf8').split('\n');
      return !/\b45\b|45\.\d/.test(lines.slice(Math.max(0, line - 5), Number(line) + 4).join('\n'));
    });
    assert.deepEqual(stale, [], 'each statement names the Electron 45 outcome beside it');
    // (c) statements of behaviour this update removed never say « 33 »: none may be left, agent docs included
    const gone = spawnSync('git', ['grep', '-nE', 'PLATFORM_HINT=wayland|agent-only reset|reset [+] detach|reset without an agent|[+] unpin|hidden window produces no frames', '--', 'src', 'scripts', 'docs/codebase-map', 'CLAUDE.md', '.claude', ':!scripts/electron-upgrade'], { cwd: REPO, encoding: 'utf8' });
    assert.deepEqual([gone.status, gone.stdout], [1, ''], 'no removed workaround or refusal is described as current');
  }, { timeout: 300000 });

  test('8 the browser, hostd and packaged-app rigs are all still run by CI', () => {
    const rigs = JSON.parse(fs.readFileSync(path.join(REPO, '.github', 'ci-rigs.json'), 'utf8')).rigs;
    const ran = new Map(rigs.map((r) => [r.id, r.class]));
    // spelled in pieces: a script named whole here would count as run by THIS rig (ci-rigs reads names in rig sources)
    const must = [...['agent-tabs', 'cli', 'cli-parity', 'daemon', 'design-proxy', 'design-source', 'popups', 'profiles', 'tab-memory', 'tabs-registry', 'tabs', 'whole-flow'].map((n) => `scripts/e2e-browser-${n}.sh`), 'test:hostd', 'test:pinned-node']; // not this rig: it needs a keyring-backed packaged app, which the runner cannot open (LOCAL_ONLY)
    assert.deepEqual(must.filter((id) => ran.get(id) !== 'RUNS_IN_CI'), [], 'none demoted: the PR\'s green CI is the proof they pass');
  });
}
