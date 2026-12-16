// #462 — the app's mirror of the daemon's profile records: read on attach, written through the daemon, kept by pushes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProfilesMirror, profilesHostMethods, PROFILES_READ, PROFILES_SET_WS, PROFILES_WRITE } from './hostd-profiles.ts';

const P = { id: 'bp-1', name: 'Work', createdAt: 1 } as never;

function pair() {
  const rec = { profiles: [] as unknown[], ws: new Map<string, string | undefined>([['w1', undefined]]) };
  const methods = new Map(profilesHostMethods({
    read: () => ({ profiles: rec.profiles as never, workspaces: [...rec.ws].map(([id, browserProfileId]) => ({ id, browserProfileId })) }),
    write: async (n) => void (rec.profiles = n),
    setWorkspace: async (id, p) => void rec.ws.set(id, p),
  }));
  const m = createProfilesMirror(async (name, args) => methods.get(name)!({}, ...args));
  return { rec, m };
}

test('profiles mirror — writes land on the daemon record and in the mirror; a push moves a workspace; detach clears', async () => {
  const { rec, m } = pair();
  await m.refresh();
  assert.deepEqual(m.getProfiles(), []);
  await m.setProfiles([P]);
  assert.deepEqual(rec.profiles, [P]);
  await m.setWorkspaceProfile('w1', 'bp-1');
  assert.equal(rec.ws.get('w1'), 'bp-1');
  assert.equal(m.profileOf('w1'), 'bp-1');
  await m.setWorkspaceProfile('w1', undefined);
  assert.equal(rec.ws.get('w1'), undefined);
  m.onPush('workspace:update', [{ id: 'w2', browserProfileId: 'bp-1' }]);
  assert.equal(m.profileOf('w2'), 'bp-1');
  m.onPush('workspaces:removed', [['w2']]);
  assert.equal(m.profileOf('w2'), undefined);
});

test('profiles mirror — MUST-FAIL arm: a write the daemon refuses is not mirrored', async () => {
  const m = createProfilesMirror(async () => { throw new Error('read-only'); });
  await assert.rejects(m.setProfiles([P]), /read-only/);
  assert.deepEqual(m.getProfiles(), []);
});

test('profiles host methods — names are daemon-only and bad args are refused', async () => {
  const methods = new Map(profilesHostMethods({ read: () => ({ profiles: [], workspaces: [] }), write: async () => {}, setWorkspace: async () => {} }));
  assert.deepEqual([...methods.keys()], [PROFILES_READ, PROFILES_WRITE, PROFILES_SET_WS]);
  await assert.rejects(Promise.resolve(methods.get(PROFILES_WRITE)!({}, 'x')), /list is required/);
  await assert.rejects(Promise.resolve(methods.get(PROFILES_SET_WS)!({}, 5, 'p')), /workspace id/);
});
