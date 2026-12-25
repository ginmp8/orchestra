// Profils navigateur (#400): the SERVICE's orchestration over fake effects — what create / rename / delete / attach do
// to the profile list, the workspace records, the panels and the partition storage, and in WHICH ORDER (a delete that
// clears storage before the old views are gone, or forgets the profile before the clear succeeded, loses sign-ins
// the human believes are erased). Mutants that must redden this file: scripts/mutate-browser-profiles.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserProfilesService, type BrowserProfilesDeps } from './browser-profiles.ts';
import type { BrowserPanelState, BrowserProfile } from '../shared/types.ts';

const A = 'bp-aaaaaaaaaaaa';
const B = 'bp-bbbbbbbbbbbb';

function rig(init?: { profiles?: BrowserProfile[]; workspaces?: Array<{ id: string; browserProfileId?: string }>; clearFails?: boolean; latency?: boolean; openOn?: string[]; settleTimesOut?: boolean }) {
  const tick = () => (init?.latency ? new Promise<void>((r) => setTimeout(r, 5)) : Promise.resolve());
  const calls: string[] = [];
  const onProfile = new Set(init?.openOn ?? []); // workspaces whose open panel runs on a profile (a re-profile moves it off)
  let profiles: BrowserProfile[] = init?.profiles ?? [];
  const workspaces = (init?.workspaces ?? []).map((w) => ({ ...w }));
  let n = 0;
  const stateOf = (wsId: string, profileId?: string): BrowserPanelState => ({
    wsId, url: '', title: '', loading: false, canGoBack: false, canGoForward: false, tabs: [], activeTabId: '',
    ...(profileId ? { profileId } : {}),
  });
  const deps: BrowserProfilesDeps = {
    getProfiles: () => profiles,
    setProfiles: async (next) => {
      calls.push(`setProfiles:${next.map((p) => p.id).join(',')}`);
      await tick(); // a real write takes time: an unserialized second operation would read the list in this gap
      profiles = next;
    },
    workspaces: () => workspaces,
    setWorkspaceProfile: async (wsId, profileId) => {
      calls.push(`record:${wsId}=${profileId ?? '-'}`);
      const w = workspaces.find((x) => x.id === wsId)!;
      if (profileId === undefined) delete w.browserProfileId;
      else w.browserProfileId = profileId;
    },
    reprofilePanel: (wsId, profileId) => {
      calls.push(`reprofile:${wsId}=${profileId ?? '-'}`);
      if (profileId === undefined) onProfile.delete(wsId);
      return stateOf(wsId, profileId);
    },
    clearEphemeral: async (wsId) => {
      calls.push(`ephemeral:${wsId}`);
    },
    openPanelsOn: () => [...onProfile],
    settleViews: async () => {
      calls.push('settle');
      return !init?.settleTimesOut;
    },
    stopSignIns: (id) => void calls.push(`stop:${id}`),
    clearStorage: async (id) => {
      calls.push(`clear:${id}`);
      await tick();
      if (init?.clearFails) throw new Error('disk on fire');
    },
    mintId: () => `bp-${String(++n).padStart(12, '0')}`,
    now: () => 1000,
  };
  return { svc: createBrowserProfilesService(deps), calls, workspaces, profiles: () => profiles };
}

const P = (id: string, name: string): BrowserProfile => ({ id, name, createdAt: 1 });
/** A is the profil principal (the oldest, listed first); B an older-style extra profile. */
const MAIN = P(A, 'Principal');
const EXTRA: BrowserProfile = { id: B, name: 'Prod', createdAt: 2 };

test('create: validates the name, mints an id, stores it; duplicate / empty refused with nothing written', async () => {
  const r = rig({ profiles: [P(A, 'Staging')] });
  const ok = await r.svc.create('  Prod admin ');
  assert.equal(ok.ok, true);
  assert.deepEqual(r.profiles().map((p) => p.name), ['Staging', 'Prod admin']);
  assert.equal((ok as { profile: BrowserProfile }).profile.id, 'bp-000000000001');
  assert.equal((ok as { profile: BrowserProfile }).profile.createdAt, 1000);
  for (const [name, reason] of [['staging', 'duplicate'], ['  ', 'empty'], ['x'.repeat(41), 'too-long']] as const) {
    const before = r.calls.length;
    const bad = await r.svc.create(name);
    assert.equal(bad.ok, false);
    assert.equal((bad as { reason: string }).reason, reason);
    assert.equal(r.calls.length, before, `${reason}: nothing written`);
  }
});

test('create: an id that is already taken is re-minted, never reused', async () => {
  const r = rig({ profiles: [P('bp-000000000001', 'Taken')] });
  const ok = await r.svc.create('Fresh');
  assert.equal((ok as { profile: BrowserProfile }).profile.id, 'bp-000000000002');
});

test('rename: keeps the id, refuses a clash with ANOTHER profile and the profil principal; unknown id refused', async () => {
  const r = rig({ profiles: [MAIN, EXTRA] });
  assert.equal((await r.svc.rename(B, 'PROD')).ok, true, 're-casing its own name is fine');
  assert.deepEqual(r.profiles().find((p) => p.id === B), { id: B, name: 'PROD', createdAt: 2 });
  assert.equal(((await r.svc.rename(B, 'principal')) as { reason: string }).reason, 'duplicate');
  assert.equal(((await r.svc.rename(A, 'Mine')) as { reason: string }).reason, 'main-profile');
  assert.deepEqual(r.profiles().map((p) => p.name), ['Principal', 'PROD'], 'unchanged after a refusal');
  assert.equal(((await r.svc.rename('bp-cccccccccccc', 'X')) as { reason: string }).reason, 'unknown-profile');
  assert.equal(r.calls.some((c) => c.startsWith('reprofile') || c.startsWith('clear')), false, 'a rename never touches a panel or storage');
});

test('create: a clock step never makes a new profile older than the profil principal', async () => {
  const r = rig({ profiles: [{ id: A, name: 'Principal', createdAt: 5000 }] });
  const res = await r.svc.create('Later'); // now() = 1000
  assert.equal(res.ok && res.profile?.createdAt, 5001);
});

test('assign: navigation éphémère records the choice THEN rebuilds the panel signed out; back to the profil principal clears the record', async () => {
  const r = rig({ profiles: [MAIN, EXTRA], workspaces: [{ id: 'w1' }] });
  const off = await r.svc.assign('w1', null);
  assert.equal(off.ok, true);
  // the old ephemeral session is cleared BEFORE the panel is rebuilt on it (F9)
  assert.deepEqual(r.calls, ['ephemeral:w1', 'record:w1=ephemeral', 'reprofile:w1=-']);
  assert.equal(r.workspaces[0].browserProfileId, 'ephemeral');
  r.calls.length = 0;
  await r.svc.assign('w1', null); // already there: nothing to clear (that session may be IN USE)
  assert.deepEqual(r.calls, ['reprofile:w1=-']);
  r.calls.length = 0;
  const on = await r.svc.assign('w1', A);
  assert.equal((on as { state: BrowserPanelState }).state.profileId, A);
  assert.deepEqual(r.calls, ['record:w1=-', `reprofile:w1=${A}`]);
  assert.equal(r.workspaces[0].browserProfileId, undefined);
});

test('assign: another profile, an unknown profile or workspace is refused and NOTHING moves', async () => {
  const r = rig({ profiles: [MAIN, EXTRA], workspaces: [{ id: 'w1' }] });
  for (const target of [B, 'bp-eeeeeeeeeeee']) assert.equal(((await r.svc.assign('w1', target)) as { reason: string }).reason, 'unknown-profile');
  assert.equal(((await r.svc.assign('ghost', A)) as { reason: string }).reason, 'unknown-workspace');
  assert.deepEqual(r.calls, []);
});

test('assign: when the panel cannot move, the record is rolled back and the error surfaces', async () => {
  const r = rig({ profiles: [MAIN], workspaces: [{ id: 'w1' }] });
  const deps2: BrowserProfilesDeps = {
    getProfiles: () => r.profiles(),
    setProfiles: async () => {},
    workspaces: () => r.workspaces,
    setWorkspaceProfile: async (wsId, id) => {
      r.calls.push(`record:${wsId}=${id ?? '-'}`);
      if (id === undefined) delete r.workspaces[0].browserProfileId;
      else r.workspaces[0].browserProfileId = id;
    },
    reprofilePanel: () => {
      throw new Error('main window not ready');
    },
    clearEphemeral: async () => {},
    openPanelsOn: () => [],
    settleViews: async () => true,
    stopSignIns: () => {},
    clearStorage: async () => {},
    mintId: () => A,
    now: () => 0,
  };
  const svc = createBrowserProfilesService(deps2);
  await assert.rejects(() => svc.assign('w1', null), /main window not ready/);
  assert.equal(r.workspaces[0].browserProfileId, undefined, 'record restored');
  assert.deepEqual(r.calls, ['record:w1=ephemeral', 'record:w1=-']);
});

test('delete: the profil principal is refused with nothing touched', async () => {
  const r = rig({ profiles: [MAIN, EXTRA], workspaces: [{ id: 'w1' }], openOn: ['w1'] });
  assert.equal(((await r.svc.remove(A)) as { reason: string }).reason, 'main-profile');
  assert.equal(((await r.svc.remove('bp-eeeeeeeeeeee')) as { reason: string }).reason, 'unknown-profile');
  assert.deepEqual(r.calls, []);
  assert.deepEqual(r.profiles().map((p) => p.id), [A, B]);
});

test('delete: another profile — records forgotten, open panels on it moved to what their record says, views settled, storage cleared, THEN forgotten', async () => {
  const r = rig({ profiles: [MAIN, EXTRA], workspaces: [{ id: 'w1', browserProfileId: B }, { id: 'w2', browserProfileId: 'ephemeral' }], openOn: ['w1'] });
  assert.equal((await r.svc.remove(B)).ok, true);
  assert.deepEqual(r.calls, ['record:w1=-', `reprofile:w1=${A}`, 'settle', `stop:${B}`, `clear:${B}`, `setProfiles:${A}`]);
  assert.deepEqual(r.workspaces.map((w) => w.browserProfileId), [undefined, 'ephemeral']);
});

test('delete: a failed storage clear KEEPS the profile (retryable) and says so', async () => {
  const r = rig({ profiles: [MAIN, EXTRA], clearFails: true });
  const res = await r.svc.remove(B);
  assert.equal((res as { reason: string }).reason, 'storage');
  assert.match((res as { message: string }).message, /disk on fire/);
  assert.deepEqual(r.profiles().map((p) => p.id), [A, B], 'profile still on record');
  assert.equal(r.calls.some((c) => c.startsWith('setProfiles')), false);
});

test('delete: views still closing after the wait ⇒ the profile is KEPT, nothing wiped', async () => {
  const r = rig({ profiles: [MAIN, EXTRA], settleTimesOut: true });
  const res = await r.svc.remove(B);
  assert.equal((res as { reason: string }).reason, 'storage');
  assert.match((res as { message: string }).message, /still closing/);
  assert.equal(r.calls.some((c) => c.startsWith('clear:') || c.startsWith('stop:') || c.startsWith('setProfiles')), false);
});

test('operations are serialized: create + delete fired together never interleave their read-modify-writes', async () => {
  const r = rig({ profiles: [MAIN, EXTRA], latency: true });
  const [c, d] = await Promise.all([r.svc.create('New'), r.svc.remove(B)]);
  assert.equal(c.ok && d.ok, true);
  assert.deepEqual(r.profiles().map((p) => p.name), ['Principal', 'New'], 'both applied, neither lost');
  const r2 = rig({ profiles: [MAIN], latency: true });
  const [x, y] = await Promise.all([r2.svc.create('One'), r2.svc.create('Two')]);
  assert.equal(x.ok && y.ok, true);
  assert.deepEqual(r2.profiles().map((p) => p.name), ['Principal', 'One', 'Two'], 'two creates in a row both land');
});
