// #1163 — `orchestra browser sign-in` end to end: the REAL CLI bundle → the host `/browser` route → the attached app → the REAL Browser
// panel of a BUILT Orchestra → a fake `op` in the app's own terminal → a fixture sign-in site. One arm per acceptance criterion.
// Oracles independent of the code under test: the fixture server's own log of what it received, the fake op's log of calls and terminals,
// the app's remote-debugging port (renderer DOM, the panel's page), a raw CDP client on the agent's proxy, and grep over every file written.
//
// Usage (via scripts/e2e-browser-signin.sh): <app-dir> --live-home <real $HOME> [--arm c1,c2] [--list] [--out dir]
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket as WS } from 'ws';
import { privateRuntimeDir } from './lib/rig-runtime.mjs';
import { startSigninSite } from './fixtures/signin/server.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };

const ARMS = ['c1-one-command', 'c2-two-agents-one-terminal', 'c3-human-sees-who-and-where', 'c4-other-site-never-filled', 'c5-several-items', 'c6-each-failure-then-works', 'c7-no-secret-anywhere', 'c8-skill-documents-it'];
if (argv.includes('--list')) {
  console.log(`arms: ${ARMS.join(' ')}`);
  process.exit(0);
}
const APP_DIR = argv[0] && !argv[0].startsWith('--') ? fs.realpathSync(argv[0]) : null;
const LIVE_HOME = flag('--live-home', null);
const ARM_LIST = (flag('--arm', null) ?? ARMS.join(',')).split(',').map((a) => ARMS.find((x) => x === a || x.startsWith(`${a}-`)) ?? a);
const refuse = (m) => { console.log(`REFUSED: ${m}`); process.exit(3); };
if (!APP_DIR) refuse('no <app-dir>');
if (!LIVE_HOME) refuse('--live-home missing');
for (const a of ARM_LIST) if (!ARMS.includes(a)) refuse(`unknown arm ${a} (have: ${ARMS.join(', ')})`);
const RIG_DIR = process.env.RIG_DIR;
const RIG_WAYLAND = process.env.RIG_WAYLAND;
if (!RIG_DIR || !RIG_WAYLAND) refuse('RIG_DIR / RIG_WAYLAND unset — run via scripts/e2e-browser-signin.sh (the contained rig)');
if (process.env.DISPLAY) refuse(`X11 DISPLAY=${process.env.DISPLAY} is set`);
if (process.env.WAYLAND_DISPLAY !== RIG_WAYLAND || RIG_WAYLAND === 'wayland-1') refuse(`WAYLAND_DISPLAY=${process.env.WAYLAND_DISPLAY} != marker-verified ${RIG_WAYLAND}`);
const OUT = flag('--out', null) || path.join(RIG_DIR, 'shots');

const RIG_BASE = fs.realpathSync(path.dirname(RIG_DIR));
const liveReal = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const LIVE_DIRS = [...fs.readdirSync(LIVE_HOME).filter((n) => n === '.claude' || n.startsWith('.claude-')).map((n) => path.join(LIVE_HOME, n)),
  path.join(LIVE_HOME, '.orchestra'), path.join(LIVE_HOME, '.config')].map(liveReal);
const mustBeScratch = (what, p) => {
  const r = liveReal(p);
  if (LIVE_DIRS.some((l) => r === l || r.startsWith(l + path.sep) || l.startsWith(r + path.sep))) refuse(`${what}=${p} is a live dir`);
  if (!(r === RIG_BASE || r.startsWith(RIG_BASE + path.sep))) refuse(`${what}=${p} is outside the rig base`);
};

// ── helpers ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
async function waitFor(fn, ms, what) {
  const t0 = Date.now(); let last;
  while (Date.now() - t0 < ms) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(150); }
  throw new Error(`timeout ${ms}ms waiting for ${what}${last instanceof Error ? `: ${last.message}` : ''}`);
}
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
const git = (cwd, args, home) => execFileSync('git', ['-c', 'user.name=rig', '-c', 'user.email=rig@example.invalid', ...args], { cwd, env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' }, stdio: 'pipe' });

class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.log = [];
    ws.on('message', (data) => {
      const m = JSON.parse(String(data)); this.log.push(m);
      const p = m.id && this.pending.get(m.id);
      if (p) { this.pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); }
    });
  }
  static async connect(url) { const ws = new WS(url, { maxPayload: 256 * 1024 * 1024 }); await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); }); return new Cdp(ws); }
  send(method, params = {}, sessionId, ms = 20000) {
    const id = ++this.id;
    return new Promise((res, rej) => { const t = setTimeout(() => { this.pending.delete(id); rej(new Error(`CDP ${method} timed out`)); }, ms); this.pending.set(id, { res: (v) => { clearTimeout(t); res(v); }, rej: (e) => { clearTimeout(t); rej(e); } }); this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
  }
  async eval(expr) { const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(`eval threw: ${r.exceptionDetails.text}`); return r.result.value; }
  close() { try { this.ws.close(); } catch {} }
}

const results = [];
function clause(arm, name, ok, detail) { results.push({ arm, name, ok: !!ok }); console.log(`  ${ok ? 'PASS' : 'FAIL'}  [${arm}] ${name} — ${detail}`); }

// ── the world ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Random per run, so a hit can only be this run's secret. The one-time code is 8 digits: it cannot be read out of a timestamp by chance.
const PASSWORD = `Zq9 pw&=${crypto.randomBytes(9).toString('base64url')}`;
const OTP = String(crypto.randomInt(10_000_000, 99_999_999));
const PLANT = `PLANTED${crypto.randomBytes(9).toString('hex')}`;
const USER = 'alice@example.test';

function seedWorld(armDir) {
  const fakeHome = path.join(armDir, 'home'), ohome = path.join(armDir, 'oh'), cfg = path.join(armDir, 'claude-config'), repoDir = path.join(armDir, 'repo'), opDir = path.join(armDir, 'op'), binDir = path.join(armDir, 'op-bin');
  for (const d of [fakeHome, ohome, cfg, repoDir, opDir, binDir]) fs.mkdirSync(d, { recursive: true });
  for (const [k, v] of Object.entries({ HOME: fakeHome, ORCHESTRA_HOME: ohome, CLAUDE_CONFIG_DIR: cfg, repo: repoDir })) mustBeScratch(k, v);
  git(repoDir, ['init', '-q', '-b', 'main'], fakeHome);
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# b1163 seed repo\n');
  git(repoDir, ['add', '.'], fakeHome); git(repoDir, ['commit', '-q', '-m', 'seed'], fakeHome);
  const account = { id: 'rig-b1163', label: 'rig', configDir: cfg };
  const workspaces = ['b1163-one', 'b1163-two'].map((name, i) => {
    const wt = path.join(armDir, 'wt', name);
    fs.mkdirSync(path.dirname(wt), { recursive: true });
    git(repoDir, ['worktree', 'add', '-q', '-b', `e2e/${name}`, wt], fakeHome);
    return { id: `ws-${name}`, name, repoPath: repoDir, worktreePath: wt, branch: `e2e/${name}`, baseBranch: 'main', createdAt: Date.now() + i, status: 'idle', agent: 'claude', accountId: account.id, key: crypto.randomBytes(24).toString('hex') };
  });
  const dir = path.join(ohome, 'userData', 'orchestra'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'store.json'), JSON.stringify({ repos: [{ path: repoDir, name: 'b1163-repo', defaultBranch: 'main', accountId: account.id }], workspaces: workspaces.map(({ key, ...w }) => w), accounts: [account], selfTuneRuns: [] }, null, 2));
  fs.writeFileSync(path.join(ohome, 'session-keys.json'), JSON.stringify({ version: 1, sessions: Object.fromEntries(workspaces.map((w) => [w.id, { hash: sha256(w.key), issuedAt: Date.now() }])) }), { mode: 0o600 });
  const stubDir = path.join(armDir, 'stub-bin'); fs.mkdirSync(stubDir, { recursive: true });
  fs.writeFileSync(path.join(stubDir, 'claude'), '#!/bin/sh\necho stub\nsleep 3600\n', { mode: 0o755 });
  // the fake `op`: the app is pointed at THIS file only (ORCHESTRA_OP_BIN) — removing it gives « op missing », never the machine's own op
  const opBin = path.join(binDir, 'op');
  const fake = path.join(repoRoot, 'scripts/fixtures/signin/fake-op.cjs');
  fs.writeFileSync(opBin, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fake)} ${JSON.stringify(opDir)} "$@"\n`, { mode: 0o755 });
  return { fakeHome, ohome, cfg, workspaces, stubDir, opDir, opBin };
}

// ── the fake op's controls ────────────────────────────────────────────────────
const ACCOUNTS = [{ url: 'work.1password.test', email: 'work@example.test', user_uuid: 'ACCWORK' }, { url: 'my.1password.test', email: 'home@example.test', user_uuid: 'ACCHOME' }];
let ctx;
function vault(items) { fs.writeFileSync(path.join(ctx.world.opDir, 'vault.json'), JSON.stringify({ accounts: ACCOUNTS, items })); }
const loginItem = (over = {}) => ({ id: 'itemfixture1', account: 'ACCWORK', title: 'Fixture login', username: USER, password: PASSWORD, url: `${ctx.FIX}/`, ...over });
const readLines = (f) => { try { return fs.readFileSync(path.join(ctx.world.opDir, f), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
function fakeOp(mode = 'auto') {
  for (const f of fs.readdirSync(ctx.world.opDir)) if (f !== 'vault.json') fs.rmSync(path.join(ctx.world.opDir, f), { force: true });
  fs.writeFileSync(path.join(ctx.world.opDir, 'mode'), mode);
}
const openGate = () => fs.writeFileSync(path.join(ctx.world.opDir, 'gate-open'), '');

// ── the CLI ───────────────────────────────────────────────────────────────────
const transcript = [];
function cli(W, args, { timeoutMs = 90000 } = {}) {
  const env = { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: ctx.world.fakeHome, ORCHESTRA_HOME: ctx.world.ohome, ORCHESTRA_WS_ID: W.id, ORCHESTRA_SESSION_KEY: W.key,
    ORCHESTRA_AGENT_TMPDIR: path.join(ctx.world.fakeHome, 'agent-tmp', W.name), LANG: 'C.UTF-8' };
  fs.mkdirSync(env.ORCHESTRA_AGENT_TMPDIR, { recursive: true });
  const t0 = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(APP_DIR, 'dist-electron/cli.js'), 'browser', ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], cwd: ctx.world.fakeHome, detached: true });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => (stdout += d)); child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }, timeoutMs);
    child.on('close', (code) => { clearTimeout(timer); transcript.push({ args, stdout, stderr, code }); resolve({ code: code ?? 137, stdout, stderr, ms: Date.now() - t0 }); });
  });
}
const show = (r) => `rc=${r.code} ${r.ms}ms stdout=${JSON.stringify(r.stdout.trim().slice(0, 300))} stderr=${JSON.stringify(r.stderr.trim().slice(0, 300))}`;
const open = async (W, url) => { const r = await cli(W, ['open', url]); if (r.code !== 0) throw new Error(`open ${url}: ${show(r)}`); };
const where = async (W) => (await cli(W, ['get', 'url'])).stdout.trim();
const bodyText = async (W) => (await cli(W, ['get', 'text', 'body'])).stdout.trim();
/** The fixture server's log since `from`. */
const received = (from) => ctx.site.log.slice(from);
/** Sign in from a clean approval state and check the site itself got the right values. */
async function signsIn(arm, name, W, url, { extra = [], otp = false } = {}) {
  await open(W, url);
  const from = ctx.site.log.length;
  const r = await cli(W, ['sign-in', ...extra], { timeoutMs: 120000 });
  const at = await where(W);
  const got = received(from);
  const passwordSent = got.some((e) => e.body.password === PASSWORD);
  const otpSent = !otp || got.some((e) => e.body.code === OTP);
  clause(arm, name, r.code === 0 && passwordSent && otpSent && at.includes('/home?who='), `${show(r)} · now ${at} · site received ${got.map((e) => e.path).join(' → ') || 'nothing'}`);
  return r;
}
/** A page of the workspace's panel through the app's OWN debug port (not the CLI/proxy chain). */
async function panelPage(urlPart) {
  const t = await waitFor(async () => (await ctx.targets()).find((x) => x.type === 'page' && x.url.includes(urlPart)) || null, 15000, `a panel page at ${urlPart}`);
  return Cdp.connect(t.webSocketDebuggerUrl);
}
const inputValues = async (urlPart) => { const p = await panelPage(urlPart); const v = await p.eval(`[...document.querySelectorAll('input:not([type=hidden])')].map((i) => i.value)`); p.close(); return v; };
const bannerText = () => ctx.ui.eval(`document.querySelector('.sign-in-banner')?.textContent ?? null`);
function post(route, body) {
  const socketPath = fs.readFileSync(path.join(ctx.world.ohome, 'sock'), 'utf8').trim();
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ socketPath, method: 'POST', path: route, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve(JSON.parse(b))); });
    req.on('error', reject); req.end(data);
  });
}

// ── arms ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const arms = {
  async 'c1-one-command'(a) {
    const { W1 } = ctx;
    fakeOp(); vault([loginItem({ otp: OTP })]);
    await signsIn(a, 'one-step form', W1, `${ctx.FIX}/one`);
    await signsIn(a, 'username-then-password form (two pages)', W1, `${ctx.FIX}/two`);
    await signsIn(a, 'username-then-password form (no navigation)', W1, `${ctx.FIX}/spa`);
    await signsIn(a, 'sign-in form beside a registration form', W1, `${ctx.FIX}/account`);
    await signsIn(a, 'two sign-in forms on one page', W1, `${ctx.FIX}/two-logins`);
    await signsIn(a, 'form-less sign-in: the button after the fields, not the header one', W1, `${ctx.FIX}/loose`);
    await signsIn(a, 'e-mail first, button « Continue with email » after a social one', W1, `${ctx.FIX}/email-first`);
    const fromStart = ctx.site.log.length;
    await signsIn(a, 'a registration form above the login form', W1, `${ctx.FIX}/start`);
    clause(a, 'the registration form got nothing and was not submitted', !received(fromStart).some((e) => e.path === '/join'), received(fromStart).map((e) => e.path).join(' → '));
    const r = await signsIn(a, 'form that then asks for a one-time code', W1, `${ctx.FIX}/otp`, { otp: true });
    clause(a, 'the answer says what was filled', /username, password, one-time code/.test(r.stdout), show(r));
    clause(a, 'the welcome page of the signed-in user is shown', (await bodyText(W1)).includes(`Welcome ${USER}`), await bodyText(W1));
  },
  async 'c2-two-agents-one-terminal'(a) {
    const { W1, W2 } = ctx;
    fakeOp('gate'); vault([loginItem()]);
    await open(W1, `${ctx.FIX}/one`); await open(W2, `${ctx.FIX}/one`);
    const from = ctx.site.log.length;
    const first = cli(W1, ['sign-in'], { timeoutMs: 120000 });
    await waitFor(() => readLines('prompts.jsonl').length === 1, 20000, 'the first approval prompt');
    const second = cli(W2, ['sign-in'], { timeoutMs: 120000 });
    await sleep(2500);
    const held = readLines('calls.jsonl').filter((c) => c.args[0] === 'item').length;
    clause(a, 'the second request waits its turn (no op call of its own while the first waits)', held === 0 && readLines('prompts.jsonl').length === 1, `item calls finished while held: ${held}; prompts: ${readLines('prompts.jsonl').length}`);
    openGate();
    const [r1, r2] = await Promise.all([first, second]);
    clause(a, 'both are served', r1.code === 0 && r2.code === 0 && received(from).filter((e) => e.path === '/one' && e.body.password === PASSWORD).length === 2, `${show(r1)} · ${show(r2)}`);
    const calls = readLines('calls.jsonl');
    const terminals = new Set(calls.map((c) => c.terminal));
    clause(a, 'the fake op sees ONE terminal', terminals.size === 1 && calls.every((c) => c.tty !== 0 && c.stdinTty) && calls.length >= 8, `${calls.length} calls in terminals ${[...terminals].join(', ')}`);
    clause(a, 'one approval served both', readLines('prompts.jsonl').length === 1, `prompts: ${readLines('prompts.jsonl').length}`);
    const lists = calls.map((c) => c.args.slice(0, 2).join(' '));
    const firstGet = lists.indexOf('item get'), secondAccountList = lists.lastIndexOf('account list');
    clause(a, 'one after the other: the second starts after the first has its item', secondAccountList > firstGet, lists.join(' | '));
  },
  async 'c3-human-sees-who-and-where'(a) {
    const { W1, ui } = ctx;
    fakeOp('gate'); vault([loginItem()]);
    await open(W1, `${ctx.FIX}/one`);
    clause(a, 'no notice before any request', (await bannerText()) === null, String(await bannerText()));
    // #1165: the sign-in alone marks the row — wait out the 30 s the `open` above left first
    const marked = () => ui.eval(`!!document.querySelector('[data-ab-mark=${JSON.stringify(W1.id)}]')`);
    clause(a, 'the row is unmarked once the agent has been idle', await waitFor(async () => !(await marked()), 45000, 'mark gone').then(() => true, () => false), 'mark of the open before');
    const run = cli(W1, ['sign-in'], { timeoutMs: 120000 });
    await waitFor(() => readLines('prompts.jsonl').length === 1, 20000, 'the approval prompt');
    const text = await waitFor(bannerText, 5000, 'the sign-in notice').catch(() => null);
    const site = `127.0.0.1:${ctx.site.port}`;
    // the name as the human reads it on the workspace's own sidebar row
    const row = await ui.eval(`[...document.querySelectorAll('.ws-item .ws-name')].map((e) => e.textContent.trim()).find((t) => t.includes(${JSON.stringify(W1.name)})) ?? null`);
    clause(a, 'while the approval is pending the window names the workspace and the site', !!text && !!row && text.includes(`« ${row} »`) && text.includes(site), `row ${JSON.stringify(row)} · notice ${JSON.stringify(text)}`);
    clause(a, 'while the approval is pending the row says the agent is browsing', await marked(), `ws ${W1.id}`);
    fs.mkdirSync(OUT, { recursive: true });
    const shot = await ui.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, 'c3-notice.png'), Buffer.from(shot.data, 'base64'));
    console.log(`  [shot] ${path.join(OUT, 'c3-notice.png')}`);
    openGate();
    const r = await run;
    clause(a, 'the notice leaves when the request ends', r.code === 0 && (await waitFor(async () => (await bannerText()) === null, 5000, 'notice gone').then(() => true, () => false)), show(r));
  },
  async 'c4-other-site-never-filled'(a) {
    const { W1 } = ctx;
    const other = ctx.FIX.replace('127.0.0.1', 'localhost');
    // (a) the page's site has no item: an item of another website is never used, asked for or not
    fakeOp(); vault([loginItem()]);
    await open(W1, `${other}/one`);
    let from = ctx.site.log.length;
    let r = await cli(W1, ['sign-in']);
    clause(a, 'another website: no match, nothing sent', r.code === 3 && received(from).length === 0, show(r));
    r = await cli(W1, ['sign-in', '--item', 'itemfixture1']);
    clause(a, 'naming the item of another website is refused, nothing sent', r.code === 4 && received(from).length === 0 && (await inputValues('localhost')).every((v) => v === ''), `${show(r)} · fields ${JSON.stringify(await inputValues('localhost'))}`);
    // (b) the page navigates between the request and the fill
    fakeOp('gate');
    await open(W1, `${ctx.FIX}/one`);
    from = ctx.site.log.length;
    const run = cli(W1, ['sign-in'], { timeoutMs: 120000 });
    await waitFor(() => readLines('prompts.jsonl').length === 1, 20000, 'the approval prompt');
    await open(W1, `${other}/one`);
    openGate();
    r = await run;
    const values = await inputValues('localhost');
    clause(a, 'navigated to another website while waiting: not filled', r.code === 4 && received(from).length === 0 && values.every((v) => v === ''), `${show(r)} · fields ${JSON.stringify(values)} · site received ${received(from).length}`);
    // (c) the second step is on another website
    fakeOp();
    await open(W1, `${ctx.FIX}/cross?to=${encodeURIComponent(`${other}/two/password?email=x`)}`);
    from = ctx.site.log.length;
    r = await cli(W1, ['sign-in'], { timeoutMs: 120000 });
    const posted = received(from);
    clause(a, 'the password step on another website gets no password', r.code === 4 && posted.length === 1 && posted.every((e) => !e.body.password), `${show(r)} · site received ${posted.map((e) => `${e.host}${e.path}`).join(' → ')} · fields ${JSON.stringify(await inputValues('localhost'))}`);
    await signsIn(a, 'the right site still signs in', W1, `${ctx.FIX}/one`);
  },
  async 'c5-several-items'(a) {
    const { W1 } = ctx;
    fakeOp(); vault([loginItem({ id: 'itemwork', title: 'Work fixture', username: 'work-user@example.test' }), loginItem({ id: 'itemhome', account: 'ACCHOME', title: 'Home fixture' })]);
    await open(W1, `${ctx.FIX}/one`);
    const from = ctx.site.log.length;
    let r = await cli(W1, ['sign-in']);
    const said = `${r.stdout}${r.stderr}`;
    clause(a, 'titles, usernames and accounts of both, nothing filled', r.code === 2 && received(from).length === 0 && ['itemwork', 'Work fixture', 'work-user@example.test', 'work@example.test', 'itemhome', 'Home fixture', USER, 'home@example.test'].every((s) => said.includes(s)), show(r));
    r = await cli(W1, ['sign-in', '--item', 'itemhome'], { timeoutMs: 120000 });
    const got = received(from);
    clause(a, 'the named one is used', r.code === 0 && got.length === 1 && got[0].body.email === USER && got[0].body.password === PASSWORD, `${show(r)} · site received ${JSON.stringify(got.map((e) => e.body.email))}`);
  },
  async 'c6-each-failure-then-works'(a) {
    const { W1 } = ctx;
    const messages = new Map();
    const fails = async (name, code, pattern, url = `${ctx.FIX}/one`) => {
      await open(W1, url);
      const from = ctx.site.log.length;
      const r = await cli(W1, ['sign-in'], { timeoutMs: 120000 });
      messages.set(name, r.stderr.trim());
      clause(a, `${name}: non-zero exit and its own message`, r.code === code && pattern.test(r.stderr) && received(from).length === 0, show(r));
    };
    const works = async (after) => { fakeOp(); vault([loginItem()]); await signsIn(a, `after « ${after} » the next request works`, W1, `${ctx.FIX}/one`); };
    fakeOp(); vault([loginItem({ url: 'https://elsewhere.example.test/' })]);
    await fails('no match', 3, /no 1Password login is saved for 127\.0\.0\.1/);
    await works('no match');
    fakeOp('deny'); vault([loginItem()]);
    await fails('approval refused', 5, /refused in 1Password.*do not retry/);
    clause(a, 'a refusal asks only once', readLines('prompts.jsonl').length === 1, `prompts: ${readLines('prompts.jsonl').length}`);
    await works('approval refused');
    fakeOp('hang'); vault([loginItem()]);
    await fails('approval timed out', 6, /nobody approved in 1Password within 6 s/);
    await works('approval timed out');
    fakeOp('locked'); vault([loginItem()]);
    await fails('1Password locked', 7, /locked or signed out/);
    await works('1Password locked');
    fakeOp(); vault([loginItem()]);
    fs.renameSync(ctx.world.opBin, `${ctx.world.opBin}.gone`);
    try { await fails('op missing', 8, /1Password CLI \(`op`\) is not installed/); } finally { fs.renameSync(`${ctx.world.opBin}.gone`, ctx.world.opBin); }
    await works('op missing');
    fakeOp(); vault([loginItem()]);
    await fails('no fillable field', 10, /no sign-in field to fill/, `${ctx.FIX}/empty`);
    clause(a, 'with nothing to fill, 1Password is not asked', readLines('calls.jsonl').length === 0, `op calls: ${readLines('calls.jsonl').length}`);
    await works('no fillable field');
    await fails('sign-up form', 10, /not a sign-in/, `${ctx.FIX}/signup`);
    for (const [name, path_] of [['« Delete account » password form', '/delete'], ['« Create account » form with one password field', '/join'], ['settings: change-password form and a « Confirm » password form', '/settings']]) {
      await open(W1, `${ctx.FIX}${path_}`);
      const from = ctx.site.log.length;
      const r = await cli(W1, ['sign-in'], { timeoutMs: 120000 });
      clause(a, `${name}: never filled, never submitted`, r.code === 10 && /not a sign-in/.test(r.stderr) && received(from).length === 0, show(r));
    }
    clause(a, 'every message is different', new Set(messages.values()).size === messages.size, [...messages.values()].map((m) => m.slice(0, 60)).join(' | '));
  },
  async 'c7-no-secret-anywhere'(a) {
    const { W1, world } = ctx;
    fakeOp(); vault([loginItem({ id: `id${PLANT}`, otp: OTP })]);
    // the agent's own CDP view: the HAR it can record, and a raw client on its proxy (Network bodies, Debugger sources)
    await open(W1, `${ctx.FIX}/otp`);
    const har = path.join(world.fakeHome, 'agent-tmp', W1.name, 'signin.har');
    const started = await cli(W1, ['network', 'har', 'start']);
    const ep = await post('/browser', { id: W1.id, key: W1.key });
    const spy = await Cdp.connect(ep.wsUrl);
    const { targetInfos } = await spy.send('Target.getTargets');
    const target = targetInfos.find((t) => t.url.includes('/otp'));
    const { sessionId } = await spy.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    await spy.send('Network.enable', { maxPostDataSize: 65536 }, sessionId);
    await spy.send('Debugger.enable', {}, sessionId);
    await spy.send('Runtime.enable', {}, sessionId);
    // sample every command line on the machine while the sign-in runs
    const argvSeen = new Set();
    const sample = () => { for (const p of fs.readdirSync('/proc')) if (/^\d+$/.test(p)) { try { const c = fs.readFileSync(`/proc/${p}/cmdline`, 'utf8'); if (c) argvSeen.add(c.replaceAll('\0', ' ')); } catch {} } };
    const sampler = setInterval(sample, 15);
    // the sampler's own positive control: a command line only /proc can show
    const marker = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)', `ARGVMARK${PLANT}`], { stdio: 'ignore' });
    const from = ctx.site.log.length;
    const r = await cli(W1, ['sign-in', '--item', `id${PLANT}`], { timeoutMs: 120000 });
    sample();
    clearInterval(sampler);
    marker.kill();
    clause(a, 'signed in with password and code (the secrets DID travel)', r.code === 0 && received(from).some((e) => e.body.password === PASSWORD) && received(from).some((e) => e.body.code === OTP), show(r));
    // The trace cuts each message short, so a POST body never reaches it: hand it the secrets on a short message of the same channel.
    await spy.send('Runtime.evaluate', { expression: `'TRACEMARK${PLANT}', ${JSON.stringify(PASSWORD)}, '${OTP}'` }, sessionId);
    await sleep(500);
    // ask the proxy for everything it holds: request bodies and every script source (the fill's included)
    for (const m of [...spy.log]) {
      if (m.method === 'Network.requestWillBeSent' && m.params.request.method === 'POST') await spy.send('Network.getRequestPostData', { requestId: m.params.requestId }, sessionId).catch(() => {});
      if (m.method === 'Debugger.scriptParsed') await spy.send('Debugger.getScriptSource', { scriptId: m.params.scriptId }, sessionId).catch(() => {});
    }
    const requests = await cli(W1, ['network', 'requests']);
    for (const line of requests.stdout.split('\n')) { const id = /\[([\w.-]+)\]\s+POST/.exec(line)?.[1] ?? /POST .*requestId=([\w.-]+)/.exec(line)?.[1]; if (id) await cli(W1, ['network', 'request', id]); }
    await cli(W1, ['console']); await cli(W1, ['snapshot']);
    const stopped = await cli(W1, ['network', 'har', 'stop', har]);
    spy.close();
    const appLog = fs.readFileSync(ctx.appLog, 'utf8') + walk(path.join(world.ohome)).filter((f) => /(^|\/)logs\/[^/]*\.log$/.test(f)).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    const sinks = {
      'CLI answer and transcript': JSON.stringify(transcript.filter((t) => t.args[0] !== 'open')),
      'app and daemon logs': appLog + walk(path.join(world.ohome)).filter((f) => /\.jsonl$/.test(f) && !f.endsWith('call-journal.jsonl')).map((f) => fs.readFileSync(f, 'utf8')).join('\n'),
      'call journal': fs.readFileSync(path.join(world.ohome, 'call-journal.jsonl'), 'utf8'),
      'argv of every process (/proc)': [...argvSeen].join('\n'),
      'argv of the fake op': readLines('calls.jsonl').map((c) => c.args.join(' ')).join('\n'),
      'CDP trace (ORCHESTRA_CDP_TRACE)': appLog.split('\n').filter((l) => /cdp\[/.test(l)).join('\n'),
      'CDP as the agent sees it (raw client + HAR)': JSON.stringify(spy.log) + (fs.existsSync(har) ? fs.readFileSync(har, 'utf8') : ''),
    };
    // the positive control: in each sink the SAME search finds a value planted on the same path
    const planted = { 'CLI answer and transcript': PLANT, 'app and daemon logs': `127.0.0.1:${ctx.site.port}`, 'call journal': `127.0.0.1:${ctx.site.port}`, 'argv of every process (/proc)': `ARGVMARK${PLANT}`, 'argv of the fake op': `id${PLANT}`, 'CDP trace (ORCHESTRA_CDP_TRACE)': `TRACEMARK${PLANT}`, 'CDP as the agent sees it (raw client + HAR)': PLANT };
    const found = (text, secret) => [secret, encodeURIComponent(secret), new URLSearchParams({ v: secret }).toString().slice(2), JSON.stringify(secret).slice(1, -1), Buffer.from(secret).toString('base64').replace(/=+$/, '')].some((f) => (/^\d+$/.test(f) ? new RegExp(`(?<![0-9A-Za-z])${f}(?![0-9A-Za-z])`).test(text) : text.includes(f)));
    for (const [name, text] of Object.entries(sinks)) {
      clause(a, `${name}: the search finds what is planted there`, found(text, planted[name]), `${text.length} chars, planted ${planted[name].slice(0, 24)}`);
      clause(a, `${name}: neither the password nor the one-time code`, !found(text, PASSWORD) && !found(text, OTP), `password ${found(text, PASSWORD)}, code ${found(text, OTP)}`);
    }
    const bodies = JSON.stringify(spy.log);
    clause(a, 'the raw client did see the POST bodies, scrubbed', bodies.includes('<redacted>') && spy.log.some((m) => m.method === 'Network.requestWillBeSent' && m.params.request.method === 'POST'), `${spy.log.length} messages; redacted marks ${bodies.split('<redacted>').length - 1}; har started rc=${started.code} stopped rc=${stopped.code}`);
    const files = walk(path.dirname(world.ohome)).filter((f) => !f.startsWith(world.opDir + path.sep));
    const dirty = files.filter((f) => { try { const t = fs.readFileSync(f, 'latin1'); return found(t, PASSWORD) || found(t, OTP); } catch { return false; } });
    const control = files.filter((f) => { try { return fs.readFileSync(f, 'latin1').includes(PLANT); } catch { return false; } });
    clause(a, 'no file under the scratch world holds them (ORCHESTRA_HOME, HOME, config, agent scratch)', dirty.length === 0 && control.length > 0, `${files.length} files; holding a secret: ${dirty.join(', ') || 'none'}; holding the planted value: ${control.length}`);
  },
  async 'c8-skill-documents-it'(a) {
    const { W1 } = ctx;
    // a workspace the app creates gets its skills installed: the file an agent of it would read
    const made = await post('/call', { id: W1.id, key: W1.key, method: 'createScratchWorkspace', args: [] });
    const worktree = made.result?.worktreePath ?? '';
    const file = path.join(worktree, '.claude/skills/orchestra-browser/SKILL.md');
    const text = await waitFor(() => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null), 30000, `the installed skill ${file}`).catch(() => '');
    clause(a, 'the installed skill documents the command', !!worktree && /orchestra browser sign-in/.test(text) && /--item <id>/.test(text), `${text.length} chars at ${file}`);
    clause(a, 'and that the panel must not be scraped for a filled field', /do not scrape the panel for a filled field/i.test(text), /.*scrape.*/i.exec(text)?.[0] ?? 'no line');
    clause(a, 'and that a refusal is reported to the human, not retried', /report it to the human and stop — do not retry/.test(text), /.*do not retry\.\*\*.*/.exec(text)?.[0]?.slice(0, 200) ?? 'no line');
  },
};
function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.isFile() && fs.statSync(p).size < 32 * 1024 * 1024) out.push(p);
  }
  return out;
}
function listProcsByHome(home) {
  const out = [];
  for (const p of fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n))) {
    try { if (fs.readFileSync(`/proc/${p}/environ`, 'utf8').split('\0').includes(`ORCHESTRA_HOME=${home}`)) { out.push(+p); continue; } } catch {}
    try { if (fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').includes(home)) out.push(+p); } catch {}
  }
  return out.filter((p) => p !== process.pid);
}

async function main() {
  const armDir = path.join(RIG_DIR, 'world'); fs.mkdirSync(armDir, { recursive: true });
  const world = seedWorld(armDir);
  const [W1, W2] = world.workspaces;
  const site = await startSigninSite({ expect: () => ({ username: USER, password: PASSWORD, otp: OTP }), plant: PLANT });
  const FIX = `http://127.0.0.1:${site.port}`;
  console.log(`[rig] fixture ${FIX}`);
  execFileSync('swaymsg', ['output', 'HEADLESS-1', 'resolution', '1400x900']);
  execFileSync('swaymsg', ['default_border', 'none']);
  const port = await freePort();
  const env = { PATH: `${world.stubDir}:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: world.fakeHome, XDG_RUNTIME_DIR: privateRuntimeDir(), DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS ?? '', XDG_CONFIG_HOME: path.join(world.fakeHome, '.config'), XDG_CACHE_HOME: path.join(world.fakeHome, '.cache'),
    WAYLAND_DISPLAY: RIG_WAYLAND, SWAYSOCK: process.env.SWAYSOCK, ELECTRON_OZONE_PLATFORM_HINT: 'wayland', ORCHESTRA_OZONE: 'wayland', ORCHESTRA_OZONE_RELAUNCHED: '1',
    ORCHESTRA_HOME: world.ohome, ORCHESTRA_DEBUG_PORT: String(port), ORCHESTRA_SELF_TUNE_CMD: '/bin/true', CLAUDE_CONFIG_DIR: world.cfg, LANG: 'C.UTF-8',
    ORCHESTRA_OP_BIN: world.opBin, ORCHESTRA_SIGNIN_APPROVAL_MS: '6000', ORCHESTRA_CDP_TRACE: '1' };
  for (const k of ['HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'ORCHESTRA_HOME', 'CLAUDE_CONFIG_DIR']) mustBeScratch(`env.${k}`, env[k]);
  if ('DISPLAY' in env || env.WAYLAND_DISPLAY !== RIG_WAYLAND) refuse('child env would reach the human display');
  { const bus = env.DBUS_SESSION_BUS_ADDRESS, busPath = bus.startsWith('unix:path=') ? bus.slice('unix:path='.length) : ''; if (!busPath || !busPath.startsWith(RIG_DIR + path.sep) || fs.existsSync(busPath)) refuse(`child D-Bus address '${bus}' is not the rig's private bus`); }
  const appLog = path.join(armDir, 'app.log');
  const fd = fs.openSync(appLog, 'w');
  const app = spawn(path.join(APP_DIR, 'node_modules/electron/dist/electron'), [APP_DIR, '--ozone-platform=wayland'], { cwd: APP_DIR, env, stdio: ['ignore', fd, fd], detached: true });
  console.log(`[rig] app pid ${app.pid} debug port ${port} log ${appLog}`);
  const targets = async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json());
  let ui;
  try {
    const target = await waitFor(async () => (await targets()).find((x) => x.type === 'page' && x.url.includes('dist/index.html')) || null, 60000, 'the app page target');
    clause('ctl', 'app-identity-path', target.url.includes(APP_DIR) && !target.url.includes('app.asar'), target.url);
    ui = await Cdp.connect(target.webSocketDebuggerUrl);
    ctx = { world, W1, W2, FIX, site, ui, targets, appLog };
    await waitFor(() => ui.eval(`document.querySelectorAll('.ws-item').length >= 2`), 30000, 'the two workspaces in the sidebar');
    await waitFor(() => fs.existsSync(path.join(world.ohome, 'sock')), 30000, 'the host socket');
    for (const a of ARM_LIST) {
      console.log(`[arm] ${a}`);
      try { await arms[a](a); } catch (e) { clause(a, 'completed', false, `ABORTED: ${e.stack || e}`); }
      openGate();
    }
  } catch (e) {
    clause('rig', 'completed', false, `ABORTED: ${e.stack || e}`);
  } finally {
    ui?.close();
    try { process.kill(-app.pid, 'SIGTERM'); } catch {}
    await sleep(2500);
    try { process.kill(-app.pid, 'SIGKILL'); } catch {}
    site.close();
    for (const p of listProcsByHome(world.ohome)) { try { process.kill(p, 'SIGKILL'); } catch {} }
    let left = listProcsByHome(world.ohome);
    for (let i = 0; i < 20 && left.length > 0; i++) { await sleep(250); left = listProcsByHome(world.ohome); }
    clause('ctl', 'teardown-no-survivors', left.length === 0, left.join(',') || 'none');
  }
  const failed = results.filter((r) => !r.ok);
  for (const a of ARM_LIST) console.log(`${results.some((r) => r.arm === a) && !results.some((r) => r.arm === a && !r.ok) ? 'ok    ' : 'NOT OK'} ${a}`);
  console.log(`BROWSER-SIGNIN RIG: ${results.length - failed.length}/${results.length} clauses PASS${failed.length ? ` — FAILED: ${failed.map((f) => `${f.arm}:${f.name}`).join(' | ')}` : ''}`);
  process.exit(failed.length || !results.length ? 1 : 0);
}
await main();
