// #1161 rig: the scratch world — a fixture Chrome cookie store in Chromium's own format, a PRIVATE session bus + gnome-keyring, a
// fixture site, and the windowless app (harness.ts). Nothing here reads the human's Chrome, keyring or session bus: every process gets an
// env built from scratch (never a spread of ours).
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDatabaseCtor } from '../../src/main/bus-binding.ts';
import { deriveKey, BUILTIN_SECRET } from '../../src/main/chrome-store.ts';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT_DIR = path.join(ROOT, 'dist-electron', 'chrome-sync-rig');
const HARNESS = path.join(OUT_DIR, 'harness.cjs');
const electronBinary = createRequire(import.meta.url)('electron') as unknown as string;

export const PRINCIPAL = 'bp-0123456789ab';
export const WS = 'ws-main';
export const WS_EPHEMERAL = 'ws-eph';
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function waitFor<T>(what: string, probe: () => Promise<T | false | null | undefined>, ms: number, every = 100): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await probe();
    if (v) return v;
    if (Date.now() > until) throw new Error(`timed out after ${ms} ms waiting for ${what}`);
    await sleep(every);
  }
}

export async function buildHarness(): Promise<void> {
  const { build } = await import('vite');
  await build({
    configFile: false,
    root: ROOT,
    logLevel: 'error',
    build: {
      ssr: path.join(ROOT, 'scripts/chrome-sync-rig/harness.ts'),
      outDir: OUT_DIR,
      emptyOutDir: true,
      minify: false,
      target: 'node20',
      rollupOptions: { output: { format: 'cjs', entryFileNames: 'harness.cjs', inlineDynamicImports: true } },
    },
  });
  // the app's own preload, for the harness window (#1162)
  await build({
    configFile: false,
    root: ROOT,
    logLevel: 'error',
    build: {
      ssr: path.join(ROOT, 'src/preload/index.ts'),
      outDir: OUT_DIR,
      emptyOutDir: false,
      minify: false,
      target: 'node20',
      rollupOptions: { output: { format: 'cjs', entryFileNames: 'preload.cjs', inlineDynamicImports: true } },
    },
  });
}

// ── the fixture Chrome store ─────────────────────────────────────────────────

export interface FixtureCookie {
  host: string;
  name: string;
  value: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  /** Chromium's column: -1 unspecified, 0 none, 1 lax, 2 strict. */
  sameSite?: -1 | 0 | 1 | 2;
  /** null = session cookie; default: one day ahead. */
  expiresMs?: number | null;
  /** When Chrome last changed it; default now. */
  updatedMs?: number;
  enc?: 'v10' | 'v11' | 'clear';
  partition?: string;
}

const chromeUs = (ms: number): number => (ms + 11_644_473_600_000) * 1000;

function encrypt(value: string, host: string, tag: 'v10' | 'v11', secret: string): Buffer {
  const c = createCipheriv('aes-128-cbc', deriveKey(secret), Buffer.alloc(16, ' '));
  const plain = Buffer.concat([createHash('sha256').update(host).digest(), Buffer.from(value, 'utf8')]);
  return Buffer.concat([Buffer.from(tag), c.update(plain), c.final()]);
}

export class ChromeStore {
  readonly file: string;
  readonly keyringSecret: string;
  constructor(profileDir: string, keyringSecret: string) {
    this.file = path.join(profileDir, 'Cookies');
    this.keyringSecret = keyringSecret;
  }

  private open(): { exec(s: string): void; prepare(s: string): { run(...a: unknown[]): void }; close(): void } {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const Database = loadDatabaseCtor() as unknown as new (f: string) => ReturnType<ChromeStore['open']>;
    const db = new Database(this.file);
    db.exec(`
      CREATE TABLE IF NOT EXISTS meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR);
      INSERT OR IGNORE INTO meta VALUES ('version', '24'), ('last_compatible_version', '24');
      CREATE TABLE IF NOT EXISTS cookies(creation_utc INTEGER NOT NULL, host_key TEXT NOT NULL, top_frame_site_key TEXT NOT NULL, name TEXT NOT NULL,
        value TEXT NOT NULL, encrypted_value BLOB NOT NULL, path TEXT NOT NULL, expires_utc INTEGER NOT NULL, is_secure INTEGER NOT NULL,
        is_httponly INTEGER NOT NULL, last_access_utc INTEGER NOT NULL, has_expires INTEGER NOT NULL, is_persistent INTEGER NOT NULL,
        priority INTEGER NOT NULL, samesite INTEGER NOT NULL, source_scheme INTEGER NOT NULL, source_port INTEGER NOT NULL,
        last_update_utc INTEGER NOT NULL, source_type INTEGER NOT NULL, has_cross_site_ancestor INTEGER NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS cookies_unique_index ON cookies(host_key, top_frame_site_key, has_cross_site_ancestor, name, path, source_scheme, source_port);
    `);
    return db;
  }

  /** Add or change cookies, the way Chrome does: in place. */
  write(...cookies: FixtureCookie[]): void {
    const db = this.open();
    const ins = db.prepare(`INSERT OR REPLACE INTO cookies VALUES (${Array(20).fill('?').join(',')})`);
    for (const c of cookies) {
      const updated = c.updatedMs ?? Date.now();
      const expires = c.expiresMs === undefined ? Date.now() + 86_400_000 : c.expiresMs;
      const enc = c.enc ?? 'v10';
      ins.run(
        chromeUs(updated), c.host, c.partition ?? '', c.name, enc === 'clear' ? c.value : '',
        enc === 'clear' ? Buffer.alloc(0) : encrypt(c.value, c.host, enc, enc === 'v10' ? BUILTIN_SECRET : this.keyringSecret),
        c.path ?? '/', expires === null ? 0 : chromeUs(expires), c.secure ? 1 : 0, c.httpOnly ? 1 : 0, chromeUs(updated),
        expires === null ? 0 : 1, expires === null ? 0 : 1, 1, c.sameSite ?? 1, c.secure ? 2 : 1, c.secure ? 443 : 80,
        chromeUs(updated), 0, c.partition ? 1 : 0,
      );
    }
    db.close();
  }

  remove(name: string): void {
    const db = this.open();
    db.prepare('DELETE FROM cookies WHERE name = ?').run(name);
    db.close();
  }

  /** The same store, stamped as a format the synchro does not read. */
  setVersion(v: number): void {
    const db = this.open();
    db.prepare("UPDATE meta SET value = ? WHERE key = 'version'").run(String(v));
    db.close();
  }
}

// ── the private keyring ──────────────────────────────────────────────────────

export class Keyring {
  readonly dir: string;
  readonly address: string;
  private bus: ChildProcess | null = null;
  constructor(dir: string) {
    this.dir = dir;
    this.address = `unix:path=${dir}/run/bus`;
  }

  private env(): Record<string, string> {
    const d = this.dir;
    return { PATH: '/usr/bin:/bin', HOME: `${d}/home`, XDG_RUNTIME_DIR: `${d}/run`, XDG_DATA_HOME: `${d}/data`, DBUS_SESSION_BUS_ADDRESS: this.address };
  }

  /** The private session bus alone: no Secret Service on it. */
  async startBus(): Promise<void> {
    fs.mkdirSync(`${this.dir}/run`, { recursive: true, mode: 0o700 });
    for (const d of ['home', 'data', 'services']) fs.mkdirSync(`${this.dir}/${d}`, { recursive: true });
    fs.writeFileSync(
      `${this.dir}/session.conf`,
      `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>${this.address}</listen><auth>EXTERNAL</auth><servicedir>${this.dir}/services</servicedir>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>\n`,
    );
    this.bus = spawn('dbus-run-session', [`--config-file=${this.dir}/session.conf`, '--', 'sleep', '900'], { env: this.env(), stdio: 'ignore', detached: true });
    await waitFor('the private bus', async () => fs.existsSync(`${this.dir}/run/bus`), 10_000);
  }

  private run(cmd: string, args: string[], input?: string): string {
    const r = spawnSync(cmd, args, { env: this.env(), input, encoding: 'utf8', timeout: 20_000 });
    if (r.status !== 0) throw new Error(`${cmd} ${args[0]} → ${r.status} ${r.stderr}`);
    return r.stdout;
  }

  /** gnome-keyring, unlocked. */
  startDaemon(): void {
    this.run('gnome-keyring-daemon', ['--login', '--components=secrets'], 'rigpw');
    this.run('gnome-keyring-daemon', ['--start', '--components=secrets']);
  }

  storeChromiumSecret(secret: string): void {
    this.run('secret-tool', ['store', '--label=Chromium Safe Storage', 'application', 'chromium'], secret);
  }

  lock(): void {
    this.run('gdbus', ['call', '--session', '--dest', 'org.freedesktop.secrets', '--object-path', '/org/freedesktop/secrets', '--method',
      'org.freedesktop.Secret.Service.Lock', "[objectpath '/org/freedesktop/secrets/collection/login']"]);
  }

  /** A locked collection is opened by a fresh daemon that is given the password (no prompt can be answered here). */
  async unlock(): Promise<void> {
    const pid = Number(/uint32 (\d+)/.exec(this.run('gdbus', ['call', '--session', '--dest', 'org.freedesktop.DBus', '--object-path', '/org/freedesktop/DBus',
      '--method', 'org.freedesktop.DBus.GetConnectionUnixProcessID', 'org.freedesktop.secrets']))?.[1]);
    process.kill(pid, 'SIGTERM');
    await waitFor('the keyring daemon to exit', async () => !fs.existsSync(`/proc/${pid}`) || /State:\s+Z/.test(fs.readFileSync(`/proc/${pid}/status`, 'utf8')), 10_000);
    this.startDaemon();
  }

  stop(): void {
    if (this.bus?.pid) {
      try { process.kill(-this.bus.pid, 'SIGKILL'); } catch { /* gone */ }
    }
    // the daemon detaches from the group: it is the only process holding this world's XDG_RUNTIME_DIR
    for (const p of fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n))) {
      try {
        if (fs.readFileSync(`/proc/${p}/comm`, 'utf8').startsWith('gnome-keyring') && fs.readFileSync(`/proc/${p}/environ`, 'utf8').includes(`XDG_RUNTIME_DIR=${this.dir}/run`)) process.kill(Number(p), 'SIGKILL');
      } catch { /* not ours to read */ }
    }
  }
}

// ── the fixture site ─────────────────────────────────────────────────────────

export class Site {
  private server: http.Server;
  port = 0;
  constructor() {
    this.server = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      const headers: Record<string, string> = { 'content-type': 'text/plain' };
      // a sign-in (or sign-out) done IN the panel: the site's own Set-Cookie
      const name = url.searchParams.get('name');
      if (url.pathname === '/set') headers['set-cookie'] = `${name}=${url.searchParams.get('value')}; Path=/; Max-Age=3600; HttpOnly`;
      res.writeHead(200, headers);
      res.end(`cookies:[${req.headers.cookie ?? ''}]`);
    });
  }
  async start(): Promise<void> {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.port = (this.server.address() as { port: number }).port;
  }
  url(pathAndQuery = '/whoami', host = 'app.fixture.test'): string {
    return `http://${host}:${this.port}${pathAndQuery}`;
  }
  stop(): void {
    this.server.close();
    this.server.closeAllConnections();
  }
}

// ── the world and the app ────────────────────────────────────────────────────

export class World {
  readonly dir: string;
  readonly home: string;
  readonly chromeDir: string;
  readonly userData: string;
  readonly keyring: Keyring;
  readonly secret = `keyring-${randomBytes(12).toString('hex')}`;
  readonly store: ChromeStore;
  /** argv of every `secret-tool` the app ran. */
  readonly argvLog: string;
  app: App | null = null;

  constructor() {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csync-'));
    this.home = path.join(this.dir, 'home');
    this.chromeDir = path.join(this.home, '.config', 'chromium', 'Default');
    this.userData = path.join(this.dir, 'userData');
    this.keyring = new Keyring(path.join(this.dir, 'kr'));
    this.store = new ChromeStore(this.chromeDir, this.secret);
    this.argvLog = path.join(this.dir, 'secret-tool.argv');
    const bin = path.join(this.dir, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'secret-tool'), `#!/bin/sh\necho "$@" >> '${this.argvLog}'\nexec /usr/bin/secret-tool "$@"\n`, { mode: 0o755 });
    for (const d of ['run', 'oh']) fs.mkdirSync(path.join(this.dir, d), { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      path.join(this.dir, 'store.json'),
      JSON.stringify({
        profiles: [{ id: PRINCIPAL, name: 'Principal', createdAt: 1 }],
        workspaces: [{ id: WS, browserProfileId: PRINCIPAL }, { id: WS_EPHEMERAL, browserProfileId: 'ephemeral' }],
      }),
    );
  }

  /** Bus + unlocked keyring holding the Chromium secret. */
  async startKeyring(): Promise<void> {
    await this.keyring.startBus();
    this.keyring.startDaemon();
    this.keyring.storeChromiumSecret(this.secret);
  }

  async startApp(site: Site): Promise<App> {
    const env = {
      PATH: `${this.dir}/bin:/usr/bin:/bin`,
      HOME: this.home,
      XDG_CONFIG_HOME: path.join(this.home, '.config'),
      XDG_CACHE_HOME: path.join(this.home, '.cache'),
      XDG_DATA_HOME: path.join(this.dir, 'kr', 'data'),
      XDG_RUNTIME_DIR: path.join(this.dir, 'run'),
      DBUS_SESSION_BUS_ADDRESS: this.keyring.address,
      ORCHESTRA_HOME: path.join(this.dir, 'oh'),
      ORCHESTRA_KEYRING: 'probe', // this world brings its own bus and Chrome: the synchro may run
      RIG_USER_DATA: this.userData,
      RIG_STORE: path.join(this.dir, 'store.json'),
      LANG: 'C.UTF-8',
    };
    const app = new App(
      spawn(electronBinary, ['--ozone-platform=headless', '--password-store=basic', `--host-resolver-rules=MAP *.fixture.test 127.0.0.1, MAP fixture.test 127.0.0.1`, HARNESS], {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: true,
      }),
      site,
    );
    this.app = app;
    await app.ready;
    return app;
  }

  destroy(): void {
    this.app?.kill();
    this.keyring.stop();
    fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

export interface PanelCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  session: boolean;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: string;
  partitionKey?: { topLevelSite: string; hasCrossSiteAncestor: boolean };
}

export class App {
  private seq = 0;
  private waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  /** Everything the app printed, the rig's own replies left out. */
  output = '';
  startMs = -1;
  readonly ready: Promise<void>;
  readonly exited: Promise<void>;
  readonly child: ChildProcess;
  private readonly site: Site;

  constructor(child: ChildProcess, site: Site) {
    this.child = child;
    this.site = site;
    let buffer = '';
    let isReady: () => void;
    let failed: (e: Error) => void;
    this.ready = new Promise((res, rej) => ((isReady = res), (failed = rej)));
    const bootTimer = setTimeout(() => failed(new Error(`the app did not start:\n${this.output.slice(-3000)}`)), 60_000);
    child.stdout?.on('data', (d) => {
      buffer += d;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('RIG:')) {
          this.output += `${line}\n`;
          continue;
        }
        const m = JSON.parse(line.slice(4)) as { ready?: boolean; startMs?: number; seq?: number; result?: unknown; error?: string };
        if (m.ready) {
          this.startMs = m.startMs ?? -1;
          clearTimeout(bootTimer);
          isReady();
        } else if (m.seq !== undefined) {
          const w = this.waiting.get(m.seq);
          this.waiting.delete(m.seq);
          if (m.error !== undefined) w?.reject(new Error(m.error));
          else w?.resolve(m.result);
        }
      }
    });
    child.stderr?.on('data', (d) => (this.output += d));
    this.exited = new Promise((r) => child.on('exit', () => r()));
  }

  call<T = unknown>(op: string, args: Record<string, string> = {}): Promise<T> {
    const seq = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no answer to ${op}:\n${this.output.slice(-2000)}`)), 60_000);
      this.waiting.set(seq, { resolve: (v) => (clearTimeout(timer), resolve(v as T)), reject: (e) => (clearTimeout(timer), reject(e)) });
      this.child.stdin?.write(`${JSON.stringify({ seq, op, ...args })}\n`);
    });
  }

  /** Open the fixture site in a workspace's panel: the page says which cookies the site received. */
  open(ws = WS, pathAndQuery = '/whoami'): Promise<string> {
    return this.call<string>('open', { ws, url: this.site.url(pathAndQuery) });
  }
  cookies(ws = WS): Promise<PanelCookie[]> {
    return this.call<PanelCookie[]>('cookies', { ws });
  }
  async value(name: string, ws = WS): Promise<string | undefined> {
    return (await this.cookies(ws)).find((c) => c.name === name)?.value;
  }
  status(): Promise<{ lastSuccessAt: number | null; lastFailure: string | null }> {
    return this.call('status');
  }

  async quit(): Promise<void> {
    await this.call('quit');
    await Promise.race([this.exited, sleep(10_000)]);
    this.kill();
  }
  kill(): void {
    if (this.child.pid) {
      try { process.kill(-this.child.pid, 'SIGKILL'); } catch { /* gone */ }
    }
  }
}
