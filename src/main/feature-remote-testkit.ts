// Test-only (not imported by shipped code): the phone's whole path — the REAL phone server process (src/acces-mobile/index.ts, spawned as
// acces-mobile-host.ts spawns it) on the fd-3 channel to the REAL `mobileRpcHandlers` of acces-mobile-routes.ts. Only what that module
// reaches into the app for (store, agent session, workspaces, update host, logger) is faked, by a module-resolution hook.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { serveRpc, type RpcHandlers, type RpcWire } from '../shared/acces-mobile-rpc.ts';
import { readFeatureRows } from './feature-store.ts';

/** What the faked boundaries do; a test changes a field to make one refuse or break. */
export interface FakeApp {
  workspaces: { id: string; name: string; branch: string; status: string; repoPath: string; accountId: string; archived: boolean }[];
  sent: { id: string; text: string }[];
  rewinds: string[];
  /** What the real wait store persists (store.json in the app). */
  humanWaits?: unknown[];
  /** Runs inside `sdkSend`: throw to break it, return a promise to hold it. */
  send: () => void | Promise<void>;
  spawn: () => { ok: boolean; id?: string; error?: string; failed?: true };
  answer: () => { ok: boolean; error?: string };
}

export function fakeApp(): FakeApp {
  return {
    workspaces: [{ id: 'w1', name: 'fix-the-thing', branch: 'fix', status: 'waiting', repoPath: '/r', accountId: 'perso', archived: false }],
    sent: [],
    rewinds: [],
    send: () => {},
    spawn: () => ({ ok: true, id: 'w2' }),
    answer: () => ({ ok: true }),
  };
}

const APP = '__featureRemoteFakeApp';
const app = `globalThis.${APP}`;
const FOLD = `[{ id: 'm1', role: 'user', text: 'first', rewindId: '11111111-1111-4111-8111-111111111111' }, { id: 'm2', role: 'user', text: 'second', rewindId: '22222222-2222-4222-8222-222222222222' }]`;
const STUBS: Record<string, string> = {
  './app-update-host': `export const appIdentity = () => ({ version: '0', startedAt: 1 }); export const appUpdateState = () => ({ kind: 'none' }); export const relaunchAll = () => ({ ok: false, code: 'dev' });`,
  './store': `export const store = { get workspaces() { return ${app}.workspaces; }, repos: [{ path: '/r', name: 'r' }], accounts: [{ id: 'perso', label: 'Perso' }], getWorkspace: (id) => ${app}.workspaces.find((w) => w.id === id),
    upsertWorkspace: async (next) => { const i = ${app}.workspaces.findIndex((w) => w.id === next.id); ${app}.workspaces[i] = next; },
    getHumanWaits: () => ${app}.humanWaits ?? [], setHumanWaits: async (next) => { ${app}.humanWaits = next; } };`,
  './agent-sdk': `export const sdkSend = async (id, text) => { await ${app}.send(); ${app}.sent.push({ id, text }); };
    export const sdkAnswerAskUserQuestion = () => ${app}.answer(); export const sdkAnswerPermission = () => ${app}.answer();
    export const sdkInterrupt = async () => {}; export const sdkListRepoSkills = async () => []; export const sdkListSkills = async () => [];
    export const sdkLiveAnswerables = () => []; export const sdkHistory = async () => []; export const sdkSlashCommands = () => []; export const sdkStopMany = () => {}; export const sdkQueueList = () => [];
    export const sdkRewind = async (id, rewindId) => { ${app}.rewinds.push(rewindId); return {}; };
    export const sdkRewindPreview = async () => ({ canRewind: true, filesChanged: [] });`,
  './acces-mobile-feed': `export const mobileFoldedMessages = async () => ${FOLD};
    export const getMobileConversation = async (id) => ({ ok: true, id, version: 1, running: false, truncated: 0, asks: [], lines: ${FOLD}.map((m) => ({ id: m.id, kind: 'user', text: m.text, rewindId: m.rewindId })) });
    export const noteMobileActivity = () => {}; export const subscribeMobileFeed = () => () => {};`,
  './mark-seen': `export const markWorkspaceSeen = async () => {};`,
  './workspaces': `export const archiveWorkspace = async () => {}; export const dispatchSpawnRequest = async () => ${app}.spawn();`,
  './logger': `export const log = { info() {}, warn() {}, error() {} }; export const scoped = () => log;`,
  './host-clients': `export const noteClientsChanged = () => {};`,
  './bloc-html-setting': `export const isBlocHtmlEnabled = () => false;`,
};

let hooked = false;
/** The modules of `STUBS` a test keeps REAL (the live feed, « seen »); the boundaries under them stay faked. */
const kept = new Set<string>();
const FAKED_UNDER = ['/acces-mobile-routes.ts', '/acces-mobile-feed.ts', '/mark-seen.ts', '/human-waits.ts'];
/** The product's `mobileRpcHandlers`, loaded with the boundaries above (its own imports are extensionless: resolved to `.ts`). */
export async function loadPhoneHandlers(fake: FakeApp, real: string[] = []): Promise<RpcHandlers> {
  (globalThis as Record<string, unknown>)[APP] = fake;
  for (const r of real) kept.add(r);
  if (!hooked) {
    hooked = true;
    registerHooks({
      resolve(specifier, context, next) {
        const parent = context.parentURL ?? '';
        if (FAKED_UNDER.some((m) => parent.endsWith(m)) && STUBS[specifier] && !kept.has(specifier)) {
          return { url: `data:text/javascript,${encodeURIComponent(STUBS[specifier])}`, shortCircuit: true };
        }
        if (specifier.startsWith('.') && !path.extname(specifier) && parent.startsWith('file:') && parent.includes('/src/')) {
          const base = new URL(specifier, parent);
          for (const candidate of [`${base.pathname}.ts`, `${base.pathname}/index.ts`]) {
            if (fs.existsSync(candidate)) return { url: pathToFileURL(candidate).href, shortCircuit: true };
          }
        }
        return next(specifier, context);
      },
    });
  }
  return (await import('./acces-mobile-routes.ts')).mobileRpcHandlers;
}

const LOGIN = 'owner@example.com';
const TOKEN = 't'.repeat(43);

export interface PhoneHost {
  home: string;
  fake: FakeApp;
  /** `as` replaces the owner's headers (a request that is not the owner's). */
  request(method: string, urlPath: string, body?: unknown, as?: Record<string, string>): Promise<{ status: number; body: Record<string, unknown> }>;
  /** The page's `fetch`, over the server's socket. */
  fetch(urlPath: string, init?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
  /** The page's long-lived `fetch('/api/stream')`: the server's own bytes, as they arrive. */
  stream(urlPath: string, signal?: AbortSignal): Promise<{ ok: boolean; status: number; body: ReadableStream<Uint8Array> }>;
  close(): void;
}

export async function startPhoneHost(fake: FakeApp = fakeApp(), real: string[] = []): Promise<PhoneHost> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feature-remote-phone-'));
  fs.chmodSync(dir, 0o700);
  const home = path.join(dir, 'home');
  process.env.ORCHESTRA_HOME = home; // where the product's handlers record (platform `orchestraHome()`)
  const handlers = await loadPhoneHandlers(fake, real);
  const sock = path.join(dir, 'am.sock');
  const tokenFile = path.join(dir, 'token');
  fs.writeFileSync(tokenFile, TOKEN + '\n', { mode: 0o600 });
  const entry = path.join(import.meta.dirname, '..', 'acces-mobile', 'index.ts');
  const child: ChildProcess = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', entry], {
    env: { PATH: process.env.PATH ?? '', ACCES_MOBILE_SOCKET: sock, ACCES_MOBILE_LOGIN: LOGIN, ACCES_MOBILE_TOKEN_FILE: tokenFile },
    stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
  });
  const channel = child.stdio[3] as unknown as RpcWire & { on(e: 'error', cb: () => void): unknown };
  channel.on('error', () => {});
  serveRpc(channel, handlers);
  let out = '';
  child.stderr!.on('data', () => {});
  await new Promise<void>((resolve, reject) => {
    const to = setTimeout(() => reject(new Error(`no listening line: ${out}`)), 10_000);
    child.stdout!.on('data', (c) => {
      out += c;
      if (out.includes('listening ')) {
        clearTimeout(to);
        resolve();
      }
    });
    child.on('exit', (code) => reject(new Error(`exited ${code}`)));
  });
  const headers = { 'Tailscale-User-Login': LOGIN, Authorization: `Bearer ${TOKEN}` };
  const raw = (method: string, urlPath: string, body?: string, extra: Record<string, string> = {}, as: Record<string, string> = headers): Promise<{ status: number; text: string }> =>
    new Promise((resolve, reject) => {
      const r = http.request({ socketPath: sock, path: urlPath, method, headers: { ...extra, ...as, ...(body ? { 'Content-Type': 'application/json' } : {}) } }, (res) => {
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text: b }));
      });
      r.on('error', reject);
      r.end(body);
    });
  const parse = (text: string): Record<string, unknown> => (text ? (JSON.parse(text) as Record<string, unknown>) : {});
  return {
    home,
    fake,
    async request(method, urlPath, body, as) {
      const r = await raw(method, urlPath, body === undefined ? undefined : JSON.stringify(body), {}, as);
      return { status: r.status, body: parse(r.text) };
    },
    async fetch(urlPath, init = {}) {
      const r = await raw(init.method ?? 'GET', urlPath, init.body);
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => parse(r.text) };
    },
    stream(urlPath, signal) {
      return new Promise((resolve, reject) => {
        const r = http.request({ socketPath: sock, path: urlPath, headers }, (res) => {
          let done = false;
          const body = new ReadableStream<Uint8Array>({
            start(c) {
              const end = (): void => { if (!done) { done = true; c.close(); } };
              res.on('data', (d: Buffer) => { if (!done) c.enqueue(new Uint8Array(d)); });
              res.on('end', end);
              res.on('close', end);
            },
          });
          resolve({ ok: res.statusCode === 200, status: res.statusCode ?? 0, body });
        });
        r.on('error', reject);
        signal?.addEventListener('abort', () => r.destroy());
        r.end();
      });
    },
    close() {
      child.kill('SIGKILL');
      delete process.env.ORCHESTRA_HOME;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** What the feature store holds: `<emploi|abandon> <feature name> <source> [outcome]` per count, sorted. The one place that reads the store. */
export async function counted(home: string): Promise<string[]> {
  const { FEATURE_CATALOGUE } = await import('../shared/feature-catalogue.ts');
  const name = (id: string): string => FEATURE_CATALOGUE.find((f) => f.id === id)?.name ?? id;
  const rows = readFeatureRows(home, Date.now());
  if (rows.unreadable) throw new Error('the feature store is unreadable');
  const lines = (n: number, line: string): string[] => Array<string>(n).fill(line);
  return [
    ...rows.daily.flatMap((r) => lines(r.n, `emploi ${name(r.feature)} ${r.source} ${r.outcome}`)),
    ...rows.abandons.flatMap((r) => lines(r.n, `abandon ${name(r.feature)} ${r.source}`)),
  ].sort();
}
