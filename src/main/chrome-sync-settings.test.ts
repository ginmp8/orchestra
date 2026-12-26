// #1162 — the channels, the service and the settings file alone (the pass recorded). The criteria end to end, with the real
// pass and the panel's cookies: scripts/chrome-sync-rig/chrome-sync-settings.rig.test.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isSiteExcluded } from '../shared/chrome-sync-settings.ts';
import { FRONTEND_ONLY_API_METHODS, HOST_API_METHODS } from '../shared/host-api-split.ts';
import { CLI_REGISTRY } from '../shared/cli-registry.ts';
import { createChromeSyncSettingsService, createChromeSyncSettingsStore } from './chrome-sync-settings.ts';
import { registerChromeSyncSettingsIpc } from './chrome-sync-settings-ipc.ts';
import type { ChromeSyncResult, ChromeSyncView } from '../shared/types';

const dirs: string[] = [];
test.after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
const tmpFile = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cs-settings-'));
  dirs.push(d);
  return path.join(d, 'orchestra', 'chrome-sync.json');
};

/** One run of the app over `file`, as chrome-sync-settings-host.ts wires it. */
function app(file: string) {
  const passes: number[] = [];
  const status = { lastSuccessAt: null as number | null, lastFailure: null as string | null };
  const handlers = new Map<string, (e: any, ...args: any[]) => unknown>();
  const store = createChromeSyncSettingsStore(() => file);
  registerChromeSyncSettingsIpc({
    ipc: { handle: (c, fn) => handlers.set(c, fn) },
    getMainWebContentsId: () => 1,
    service: createChromeSyncSettingsService({ store, runPass: async () => void passes.push(1), status: () => ({ ...status }), warn: () => {} }),
    log: { warn: () => {}, error: () => {} },
  });
  const frame = {};
  const human = { sender: { id: 1, mainFrame: frame }, senderFrame: frame };
  const call = (channel: string, arg?: unknown, from: unknown = human) => handlers.get(channel)!(from, arg);
  return {
    passes,
    status,
    store,
    view: () => call('chromeSync:state') as ChromeSyncView,
    setEnabled: (on: unknown, from?: unknown) => call('chromeSync:setEnabled', on, from) as ChromeSyncResult,
    exclude: (s: unknown, from?: unknown) => call('chromeSync:exclude', s, from) as ChromeSyncResult,
    include: (s: unknown, from?: unknown) => call('chromeSync:include', s, from) as ChromeSyncResult,
  };
}

test('1. the synchro turns off and on; off survives a restart; turning it on runs a pass at once', () => {
  const file = tmpFile();
  const first = app(file);
  assert.equal(first.view().enabled, true, 'on by default');
  first.setEnabled(false);
  assert.equal(first.passes.length, 1, 'turning off asks for the pass that hands the copied sign-ins over');
  const restarted = app(file);
  assert.equal(restarted.view().enabled, false, 'off survives a restart');
  assert.equal(restarted.store.read().enabled, false, 'and is what a pass reads');
  restarted.setEnabled(true);
  assert.equal(restarted.passes.length, 1, 'turning on asks for a pass in the same call');
  restarted.setEnabled(true);
  assert.equal(restarted.passes.length, 1, 'already on: nothing to run');
  assert.equal(app(file).view().enabled, true);
});

test('2. Settings reads the last successful pass and, after a failure, its reason as the pass worded it', () => {
  const a = app(tmpFile());
  assert.deepEqual([a.view().lastSuccessAt, a.view().lastFailure], [null, null]);
  a.status.lastSuccessAt = 1_800_000_000_000;
  a.status.lastFailure = 'The keyring is locked.';
  assert.deepEqual([a.view().lastSuccessAt, a.view().lastFailure], [1_800_000_000_000, 'The keyring is locked.']);
});

test('3. an added site covers its subdomains in the list a pass reads', () => {
  const file = tmpFile();
  const a = app(file);
  assert.ok(a.exclude('https://Example.com/login').ok);
  const read = app(file).store.read().excludedSites;
  assert.deepEqual(read, ['example.com']);
  for (const host of ['.example.com', 'accounts.example.com']) assert.ok(isSiteExcluded(host, read), host);
  assert.ok(!isSiteExcluded('example.org', read));
  assert.equal(a.passes.length, 1, 'excluding asks for the pass that hands the site’s sign-ins over');
});

test('4. removing a site from the list resumes it with a pass at once', () => {
  const file = tmpFile();
  const a = app(file);
  a.exclude('example.com');
  a.exclude('other.test');
  assert.ok(a.include('example.com').ok);
  assert.deepEqual(app(file).store.read().excludedSites, ['other.test']);
  assert.equal(a.passes.length, 3, 'two exclusions, one removal');
  a.setEnabled(false);
  a.include('other.test');
  assert.equal(a.passes.length, 4, 'off: removing runs no pass');
});

test('5. an invalid or duplicate site is refused with the reason, and the list is unchanged', () => {
  const a = app(tmpFile());
  a.exclude('example.com');
  for (const [raw, reason, says] of [
    ['not a site', 'invalid', /is not a site name/],
    ['com', 'invalid', /is not a site name/],
    ['', 'empty', /Enter a site/],
    ['EXAMPLE.com', 'duplicate', /already excluded/],
    ['app.example.com', 'duplicate', /already excluded by “example\.com”/],
  ] as const) {
    const r = a.exclude(raw);
    assert.ok(!r.ok, raw);
    assert.equal(r.reason, reason, raw);
    assert.match(r.message, says);
    assert.deepEqual(r.view.excludedSites, ['example.com']);
  }
});

test('6. no agent can change the settings: a foreign sender is refused, and no agent surface has the operations', () => {
  const file = tmpFile();
  const a = app(file);
  a.exclude('example.com');
  const before = fs.readFileSync(file, 'utf8');
  const asked = a.passes.length;
  const foreign = { sender: { id: 2, mainFrame: null }, senderFrame: {} };
  const frame = {};
  const subframe = { sender: { id: 1, mainFrame: frame }, senderFrame: {} };
  for (const from of [foreign, subframe]) {
    for (const r of [a.setEnabled(false, from), a.exclude('other.test', from), a.include('example.com', from)]) {
      assert.ok(!r.ok && r.reason === 'not-human');
    }
  }
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(a.passes.length, asked);

  // The daemon serves HOST_API_METHODS to the CLI, the phone and Slack; the CLI grammar is CLI_REGISTRY.
  const ops = ['chromeSyncState', 'chromeSyncSetEnabled', 'chromeSyncExclude', 'chromeSyncInclude'];
  for (const m of ops) assert.ok(FRONTEND_ONLY_API_METHODS.includes(m) && !HOST_API_METHODS.includes(m), m);
  assert.deepEqual(CLI_REGISTRY.filter((e) => /chrome/i.test(`${e.noun} ${e.verb}`)), []);
  const src = path.join(process.cwd(), 'src');
  const surfaces = [
    ...fs.readdirSync(path.join(src, 'cli')).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).map((f) => `cli/${f}`),
    'main/hooks-server.ts', 'main/api-handlers.ts', 'main/agent-sdk.ts', 'main/acces-mobile-routes.ts', 'main/slack-routes.ts',
    'main/browser-cdp-host.ts', 'main/browser-cdp-proxy.ts',
  ];
  const names = /chromeSync(SetEnabled|Exclude|Include)\b|chromeSync:(setEnabled|exclude|include)|chrome-sync-settings|ChromeSyncSettings(Store|Service|Ipc)/;
  const read = (rel: string) => fs.readFileSync(path.join(src, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.match(read('main/chrome-sync-settings-host.ts'), names, 'positive control: the scan sees the human wiring');
  for (const f of surfaces) {
    // api-handlers names the members once, in the union of what its table OMITS: judge the table and the handlers.
    let text = read(f);
    if (f === 'main/api-handlers.ts') {
      const at = text.indexOf('export const METHOD_IPC_CHANNELS');
      assert.ok(at > 0, 'the channel table was found');
      text = text.slice(at);
    }
    assert.doesNotMatch(text, names, `${f} reaches the Chrome sync settings`);
  }
});

test('an unreadable or corrupt settings file reads as OFF and says so; turning on writes a new one', () => {
  const file = tmpFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{"enabled":');
  const a = app(file);
  assert.equal(a.view().enabled, false);
  assert.match(a.view().problem ?? '', /could not be read/);
  a.setEnabled(true);
  assert.deepEqual([a.view().enabled, a.view().problem, a.passes.length], [true, null, 1]);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(`${file}.bad`, 'utf8'), '{"enabled":', 'the unreadable content is kept');
});

test('a file that cannot be read is never written over', () => {
  const file = tmpFile();
  fs.mkdirSync(file, { recursive: true }); // EISDIR: a read that fails for another reason than absence
  const a = app(file);
  const r = a.setEnabled(true);
  assert.ok(!r.ok && r.reason === 'failed');
  assert.ok(fs.statSync(file).isDirectory());
  assert.equal(a.passes.length, 0);
});
