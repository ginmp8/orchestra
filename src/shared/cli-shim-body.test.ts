// #461: the CLI launched with no display (a session the daemon started) must not die on the Wayland/X11 ozone init.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CLI_OZONE_LINE, posixCliShimBody } from './cli-shim-body.ts';
import { resolveHostdCommand } from '../main/hostd-unit.ts';

test('an Electron shim exports the headless ozone hint before exec; a node shim does not', () => {
  const el = posixCliShimBody('m', '"/s/App.AppImage" cli', true);
  const lines = el.split('\n');
  assert.ok(lines.indexOf(CLI_OZONE_LINE) > 0 && lines.indexOf(CLI_OZONE_LINE) < lines.findIndex((l) => l.startsWith('exec ')));
  assert.ok(!posixCliShimBody('m', '"/usr/bin/node" "/x/cli.js"', false).includes('OZONE'));
});

test('the daemon unit still reads its binary from the new shim', () => {
  assert.deepEqual(resolveHostdCommand({}, { shimBody: posixCliShimBody('m', '"/s/App.AppImage" cli', true) }), { exec: '/s/App.AppImage', args: [] });
});
