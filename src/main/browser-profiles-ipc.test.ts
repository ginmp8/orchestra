// Profils navigateur (#400) — the window's IPC channels over the service. Since #1187 (every action of the app has a command, ADR 0016) there is no
// "human only" sender check: `orchestra profile …` calls the same service (main/window-actions.ts). Mutants: scripts/mutate-browser-profiles.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BROWSER_PROFILE_IPC_CHANNELS, registerBrowserProfilesIpc } from './browser-profiles-ipc.ts';
import type { BrowserProfilesService } from './browser-profiles.ts';
import type { BrowserProfileResult } from '../shared/types.ts';

const OK: BrowserProfileResult = { ok: true, profiles: [] };

function rig(over: Partial<BrowserProfilesService> = {}) {
  const handlers = new Map<string, (...a: any[]) => unknown>();
  const served: string[] = [];
  const log: string[] = [];
  const svc: BrowserProfilesService = {
    list: () => [],
    create: async (n) => (served.push(`create:${String(n)}`), OK),
    rename: async (i, n) => (served.push(`rename:${String(i)}:${String(n)}`), OK),
    remove: async (i) => (served.push(`delete:${String(i)}`), OK),
    assign: async (w, p) => (served.push(`assign:${String(w)}:${String(p)}`), OK),
    ...over,
  };
  registerBrowserProfilesIpc({ ipc: { handle: (c, fn) => void handlers.set(c, fn) }, service: svc, log: { error: (m) => void log.push(m) } });
  return { handlers, served, log };
}

test('every channel in the table is registered, and each write reaches the service with its arguments', async () => {
  const r = rig();
  assert.deepEqual([...r.handlers.keys()].sort(), BROWSER_PROFILE_IPC_CHANNELS.map((c) => c.channel).sort());
  await r.handlers.get('browserProfiles:create')!('Staging');
  await r.handlers.get('browserProfiles:rename')!('bp-aaaaaaaaaaaa', 'X');
  await r.handlers.get('browserProfiles:delete')!('bp-aaaaaaaaaaaa');
  await r.handlers.get('browser:profileAttach')!('ws1', 'bp-aaaaaaaaaaaa');
  assert.deepEqual(r.served, ['create:Staging', 'rename:bp-aaaaaaaaaaaa:X', 'delete:bp-aaaaaaaaaaaa', 'assign:ws1:bp-aaaaaaaaaaaa']);
  assert.deepEqual(await r.handlers.get('browserProfiles:list')!(), []);
});

test('an unexpected service failure becomes a refusal the UI can show — the invoke never rejects', async () => {
  const r = rig({ create: async () => { throw new Error('boom'); } });
  const res = (await r.handlers.get('browserProfiles:create')!('x')) as BrowserProfileResult;
  assert.equal(res.ok, false);
  assert.equal((res as { reason: string }).reason, 'failed');
  assert.match((res as { message: string }).message, /boom/);
  assert.equal(r.log.length, 1);
});
