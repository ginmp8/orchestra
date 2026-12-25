import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideSpawnProfile } from './spawn-profile.ts';
import type { BrowserProfile } from './types.ts';

const MAIN: BrowserProfile = { id: 'bp-0123456789ab', name: 'Principal', createdAt: 1 };
const OTHER: BrowserProfile = { id: 'bp-fedcba987654', name: 'Prod', createdAt: 2 };
const profiles = [OTHER, MAIN];

test('no --profile → nothing to say', () => {
  assert.deepEqual(decideSpawnProfile({ requested: undefined, profiles }), { kind: 'none' });
});

test('the profil principal, by id or by name (trimmed, any case), is honoured: the worker carries it anyway', () => {
  for (const requested of [MAIN.id, 'principal', '  PRINCIPAL ']) {
    const d = decideSpawnProfile({ requested, profiles });
    assert.equal(d.kind, 'honoured', requested);
    assert.match(d.kind === 'honoured' ? d.message : '', /Principal/);
  }
});

test('any other profile or a made-up name is refused the same way, naming no other profile; the worker is on the profil principal', () => {
  for (const requested of [OTHER.id, 'Prod', 'nope', '']) {
    const d = decideSpawnProfile({ requested, profiles });
    assert.equal(d.kind, 'refused', requested);
    const message = d.kind === 'refused' ? d.message : '';
    assert.match(message, /^--profile not applied: only the profil principal can be carried, not /);
    assert.match(message, /The worker starts on the profil principal\.$/);
    if (requested !== OTHER.id) assert.doesNotMatch(message, /bp-/, 'no lookup of the human’s other profiles');
  }
});
