import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EFFORT_LEVELS,
  MODEL_DEFAULT_EFFORT,
  effortForNewWorkspace,
  normalizeEffortDefaults,
  parseEffortArg,
  pinAfterSlashCommand,
} from './effort-defaults.ts';

const D = { workspace: 'xhigh', spawned: 'low' } as const;

test('levels are the five SDK stops, lowest first', () => {
  assert.deepEqual([...EFFORT_LEVELS], ['low', 'medium', 'high', 'xhigh', 'max']);
});

test('normalize: absent/invalid store values fall back to "model default" (pins nothing)', () => {
  assert.deepEqual(normalizeEffortDefaults(undefined), { workspace: 'default', spawned: 'default' });
  assert.deepEqual(
    normalizeEffortDefaults({ workspace: 'ultra' as never, spawned: 'max' }),
    { workspace: 'default', spawned: 'max' },
  );
  // A partial patch keeps the other kind's stored value once merged by the caller.
  assert.equal(normalizeEffortDefaults({ ...D, spawned: 'medium' }).workspace, 'xhigh');
});

test('a new workspace takes the effort of ITS kind', () => {
  assert.equal(effortForNewWorkspace(D, 'workspace'), 'xhigh');
  assert.equal(effortForNewWorkspace(D, 'spawned'), 'low');
});

test('"model default" leaves the workspace unpinned (undefined, never the marker string)', () => {
  const none = { workspace: MODEL_DEFAULT_EFFORT, spawned: 'max' } as const;
  assert.equal(effortForNewWorkspace(none, 'workspace'), undefined);
  assert.equal(effortForNewWorkspace(none, 'spawned'), 'max');
});

// spawn --effort (fleet policy: OPS high, workers xhigh) — only known levels pass.
test('parseEffortArg accepts every known level, case/space-insensitive', () => {
  for (const l of ['low', 'medium', 'high', 'xhigh', 'max']) assert.equal(parseEffortArg(l), l);
  assert.equal(parseEffortArg('  XHigh '), 'xhigh');
});
test('parseEffortArg refuses unknown values (the spawn is refused, never silently defaulted)', () => {
  for (const v of ['extreme', 'default', 'hi', '1']) assert.equal(parseEffortArg(v), null);
  assert.equal(parseEffortArg(''), null);
  assert.equal(parseEffortArg(undefined), null);
});

test('pinAfterSlashCommand: a typed /effort moves the pin; nothing else does', () => {
  assert.equal(pinAfterSlashCommand({ pin: 'high', before: 'high', after: 'low' }), 'low');
  // Not pinned: the slider follows the live value, the workspace stays unpinned.
  assert.equal(pinAfterSlashCommand({ pin: undefined, before: 'medium', after: 'low' }), null);
  // Another command (/cost) under an organization cap: applied differs from the pin but did not move.
  assert.equal(pinAfterSlashCommand({ pin: 'max', before: 'high', after: 'high' }), null);
  // Nothing read before: no evidence that the command changed it.
  assert.equal(pinAfterSlashCommand({ pin: 'high', before: undefined, after: 'low' }), null);
  assert.equal(pinAfterSlashCommand({ pin: 'high', before: 'high', after: undefined }), null);
});
