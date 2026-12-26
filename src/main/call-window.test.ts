// #1187 — a window verb through the REAL /call route and the REAL reverse link: resolved and journaled by the host, served by the app's actions;
// with no app, the records the daemon holds are served and the rest is refused in one line.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { callRouteReply, type CallRouteDeps } from './call-route-host.ts';
import { callWindow, type CallWindowDeps } from './call-window.ts';
import { answerHostRequest, attachClientLink, OPEN_ORCHESTRA_MESSAGE } from './hostd-reverse-call.ts';
import { serveWindowCall, windowActions } from './window-actions.ts';
import { createWindowFallback } from './window-fallback.ts';
import { profileWorld } from './window-actions.test.ts';
import { WINDOW_CALL_METHOD } from '../shared/window-verbs.ts';

function host(extra: CallWindowDeps = {}) {
  const journal: Array<{ method: string; outcome: string; caller: string | null; target: string | null }> = [];
  const deps: CallRouteDeps = {
    verify: () => 'ok',
    workspaces: () => [{ id: 'aaaaaaaa-0000-0000-0000-000000000001', branch: 'one', name: 'one' }, { id: 'bbbbbbbb-0000-0000-0000-000000000002', branch: 'two', name: 'two' }] as never,
    handlerFor: () => undefined,
    overrides: [(ctx) => callWindow(ctx, extra)],
    journal: (l) => journal.push(l),
    now: () => 1,
  };
  const asAgent = (method: string, args: unknown[], target?: string) =>
    callRouteReply({ id: 'aaaaaaaa-0000-0000-0000-000000000001', key: 'k', method, args, ...(target ? { target } : {}) }, deps);
  return { journal, asAgent };
}

/** The app end of the attach link: answers `window.call` with real actions. */
function attachApp() {
  const p = profileWorld(['aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002']);
  const opened: unknown[] = [];
  const actions = windowActions({ profiles: p.service, command: async (c) => (opened.push(c), null), panel: { state: () => ({}), navigate: async () => ({}), back: () => {}, forward: () => {}, reload: () => {}, tabNew: () => ({ ok: true }), tabActivate: () => ({ ok: true }), tabClose: () => ({ ok: true }) } });
  const handle = attachClientLink((frame) => {
    queueMicrotask(() => answerHostRequest(frame, { [WINDOW_CALL_METHOD]: (x) => serveWindowCall(actions, x) }, (reply) => void handle.deliver(reply)));
  });
  return { p, opened, detach: () => handle.detach() };
}

test('an agent drives its own and another workspace\'s panel and profile; each write leaves one journal line, a read none', async () => {
  const app = attachApp();
  try {
    const h = host();
    assert.equal((await h.asAgent('browserShow', [], 'one')).ok, true);
    assert.equal((await h.asAgent('browserShow', [], 'two')).ok, true);
    assert.equal((await h.asAgent('browserProfileAttach', ['ephemeral'], 'two')).ok, true);
    assert.equal(app.p.ws.get('bbbbbbbb-0000-0000-0000-000000000002'), 'ephemeral');
    const list = await h.asAgent('browserProfiles', []);
    assert.ok(list.ok && (list.result as unknown[]).length === 1);
    assert.deepEqual(h.journal.map((l) => [l.method, l.outcome]), [['browserShow', 'ok'], ['browserShow', 'ok'], ['browserProfileAttach', 'ok']]);
    assert.equal(h.journal[1].target, 'bbbbbbbb-0000-0000-0000-000000000002');
    const dup = await h.asAgent('browserProfileCreate', ['Principal']);
    assert.ok(!dup.ok);
    assert.equal(h.journal.at(-1)?.outcome, 'refused');
  } finally {
    app.detach();
  }
});

test('no app open: a verb that needs the window says so in one line; nothing is run', async () => {
  const h = host();
  for (const [method, args, target] of [['browserShow', [], 'one'], ['blocNavigationPending', [], undefined], ['browserProfileDelete', ['x'], undefined]] as const) {
    const r = await h.asAgent(method, [...args], target);
    assert.deepEqual(r, { ok: false, error: OPEN_ORCHESTRA_MESSAGE }, method);
    assert.ok(!OPEN_ORCHESTRA_MESSAGE.includes('\n'));
  }
});

test('no app open: the profile records and the synchro Chrome\'s settings are served by the daemon, with the same refusals', async () => {
  const p = profileWorld();
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cw-')), 'chrome-sync.json');
  let profiles = p.profiles();
  const records = new Map<string, string | undefined>([['aaaaaaaa-0000-0000-0000-000000000001', undefined]]);
  const fallback = createWindowFallback({
    getProfiles: () => profiles,
    setProfiles: async (n) => { profiles = n; },
    workspaces: () => [...records].map(([id, browserProfileId]) => ({ id, browserProfileId })),
    setWorkspaceProfile: async (id, v) => void records.set(id, v),
    chromeSyncFile: () => file,
    mintId: () => 'bp-00000000000f',
    now: () => 5,
    warn: () => {},
  });
  const h = host({ fallback });
  assert.equal((await h.asAgent('browserProfileCreate', ['Staging'])).ok, true);
  assert.equal(profiles.length, 2);
  assert.equal((await h.asAgent('browserProfileAttach', ['ephemeral'], 'one')).ok, true);
  assert.equal(records.get('aaaaaaaa-0000-0000-0000-000000000001'), 'ephemeral');
  assert.equal((await h.asAgent('chromeSyncExclude', ['example.com'])).ok, true);
  const dup = await h.asAgent('chromeSyncExclude', ['example.com']);
  assert.ok(!dup.ok && dup.error.length > 10);
  assert.equal((await h.asAgent('chromeSyncSetEnabled', [false])).ok, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { enabled: false, excludedSites: ['example.com'] });
});

test('an archived workspace gets no panel back; a host method is not the window\'s', async () => {
  const app = attachApp();
  try {
    const h = host({ isArchived: (id) => id.startsWith('bbbb') });
    const r = await h.asAgent('browserShow', [], 'two');
    assert.ok(!r.ok && /archived/.test(r.error));
    assert.equal(await callWindow({ method: 'listWorkspaces', args: [], target: null }, {}), null);
  } finally {
    app.detach();
  }
});
