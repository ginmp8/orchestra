// #1206: where the relaunched window goes under sway, as pure data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRelaunchPlace, serializeRelaunchPlace, swayPlaceCommands, swayPlaceOf } from './window-relaunch.ts';

const tree = {
  type: 'root',
  nodes: [
    { type: 'output', name: '__i3', nodes: [{ type: 'workspace', name: '__i3_scratch', floating_nodes: [{ type: 'floating_con', pid: 9 }] }] },
    {
      type: 'output', name: 'DP-1',
      nodes: [
        { type: 'workspace', name: '1', nodes: [{ type: 'con', pid: 5 }] },
        { type: 'workspace', name: '3: web', nodes: [{ type: 'con', nodes: [{ type: 'con', pid: 7 }] }], floating_nodes: [{ type: 'floating_con', pid: 8 }] },
      ],
    },
  ],
};

test('the workspace that holds the window of a pid: tiled, nested, floating, scratchpad; none for an unknown pid', () => {
  assert.equal(swayPlaceOf(tree, 5), '1');
  assert.equal(swayPlaceOf(tree, 7), '3: web');
  assert.equal(swayPlaceOf(tree, 8), '3: web');
  assert.equal(swayPlaceOf(tree, 9), '__i3_scratch');
  assert.equal(swayPlaceOf(tree, 6), null);
  assert.equal(swayPlaceOf(null, 5), null);
});

test('the rules for the new window: its workspace and no focus; the scratchpad stays the scratchpad; no workspace = no focus only', () => {
  assert.deepEqual(swayPlaceCommands({ workspace: '3: web' }, 42), ['no_focus [pid=42]', 'assign [pid=42] workspace "3: web"']);
  assert.deepEqual(swayPlaceCommands({ workspace: '__i3_scratch' }, 42), ['no_focus [pid=42]', 'for_window [pid=42] move scratchpad']);
  assert.deepEqual(swayPlaceCommands({ workspace: null }, 42), ['no_focus [pid=42]']);
});

test('a workspace name cannot inject a second sway command', () => {
  assert.deepEqual(swayPlaceCommands({ workspace: 'a"; exit; "' }, 42), ['no_focus [pid=42]']);
  assert.deepEqual(swayPlaceCommands({ workspace: 'a\nexit' }, 42), ['no_focus [pid=42]']);
});

test('the place rides the relaunch in an env var; absent = an ordinary start', () => {
  assert.deepEqual(parseRelaunchPlace(serializeRelaunchPlace({ workspace: '3: web' })), { workspace: '3: web' });
  assert.deepEqual(parseRelaunchPlace(serializeRelaunchPlace({ workspace: null })), { workspace: null });
  assert.equal(parseRelaunchPlace(undefined), null);
  assert.equal(parseRelaunchPlace(''), null);
  assert.deepEqual(parseRelaunchPlace('not json'), { workspace: null });
});
