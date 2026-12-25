// #401/#1160 — SOURCE-LEVEL guard for the spawn-profile seam in modules `node --test` cannot import (workspaces.ts, hooks-server.ts load
// Electron). The pure rule is driven in shared/spawn-profile.test.ts, the built CLI in cli/spawn-profile.test.ts, the BUILT app in
// scripts/e2e-spawn-profile.mjs. ADR 0019: every new workspace carries the profil principal, so a spawn writes NO profile choice on a record.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p: string) => fs.readFileSync(path.join(repoRoot, p), 'utf8');
const ws = read('src/main/workspaces.ts');
const hooks = read('src/main/hooks-server.ts');
const types = read('src/shared/types.ts');

function bodyOf(src: string, decl: string): string {
  const i = src.indexOf(decl);
  assert.notEqual(i, -1, `declaration not found: ${decl}`);
  const j = src.indexOf('\n}\n', i);
  assert.notEqual(j, -1, `end of ${decl} not found`);
  return src.slice(i, j);
}
const dispatch = bodyOf(ws, 'export async function dispatchSpawnRequest(');
const create = bodyOf(ws, 'export async function createWorkspace(');

test('CONTROL: the extractor finds the real bodies', () => {
  assert.match(dispatch, /createWorkspace\(/);
  assert.match(create, /store\.upsertWorkspace\(ws\)/);
});

test('no creation path records a browser choice: a new workspace — human, agent or detached — carries the profil principal', () => {
  assert.doesNotMatch(create, /browserProfileId|profileAtCreation/);
  assert.doesNotMatch(dispatch, /browserProfileId/);
  const i = types.indexOf('export interface CreateWorkspaceInput');
  assert.doesNotMatch(types.slice(i, types.indexOf('\n}\n', i)), /browserProfile/, 'CreateWorkspaceInput crosses the renderer IPC: it carries no profile');
  assert.doesNotMatch(read('src/cli/index.ts'), /browserProfileAttach|browser-profiles/);
});

test('`--profile` is answered from the live profile list, on the ok result AND on a kept (failed-start) child', () => {
  assert.match(dispatch, /decideSpawnProfile\(\{ requested: input\.profile, profiles: store\.getBrowserProfiles\(\) \}\)/);
  assert.match(dispatch, /profileDecision\.kind === 'none' \? \{\} : \{ profile: \{ applied: profileDecision\.kind === 'honoured', message: profileDecision\.message \} \}/);
  assert.equal(dispatch.split('...profileReport()').length - 1, 2);
  const route = hooks.slice(hooks.indexOf("route === '/spawn'"), hooks.indexOf("route === '/peers'"));
  assert.match(route, /profile: typeof msg\.profile === 'string' \? msg\.profile : undefined,/);
});

test('whoami shows the carried profile only to the VOUCHED live session of that workspace (M2) — never `null` for an unvouched caller', () => {
  const who = bodyOf(ws, 'export function dispatchWhoamiRequest(');
  assert.match(who, /const vouched = !!input\.key && sessionKeys\(\)\.verify\(id, input\.key\) === 'ok';/);
  assert.match(who, /const profiles = vouched \? store\.getBrowserProfiles\(\) : \[\];/, 'an unvouched caller never even reads the profile list');
  assert.match(who, /const heldId = effectiveProfileId\(ws\.browserProfileId, profiles\);/);
  assert.match(who, /\.\.\.\(vouched \? \{ browserProfile: held \? \{ id: held\.id, name: held\.name \} : null \} : \{\}\),/, 'omitted (not null) when unvouched');
  const route = hooks.slice(hooks.indexOf("route === '/whoami'"), hooks.indexOf("route === '/migrateAccount'"));
  assert.match(route, /dispatchWhoamiRequest\(\{ id: msg\.id, key: typeof msg\.key === 'string' \? msg\.key : undefined \}\)/);
});
