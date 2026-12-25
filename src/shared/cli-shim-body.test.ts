import test from 'node:test';
import assert from 'node:assert/strict';
import { electronCliInvoke, posixCliShimBody } from './cli-shim-body.ts';
import { resolveHostdCommand } from '../main/hostd-unit.ts';

test('an Electron shim passes the headless platform flag BEFORE `cli`; a node shim passes none (#1159: the env hint is ignored)', () => {
  const el = posixCliShimBody('m', electronCliInvoke('/s/App.AppImage'));
  assert.match(el, /^exec "\/s\/App\.AppImage" --ozone-platform=headless cli "\$@"$/m);
  assert.doesNotMatch(el, /OZONE_PLATFORM_HINT/);
  assert.doesNotMatch(posixCliShimBody('m', '"/usr/bin/node" "/x/cli.js"'), /ozone/i);
});

test('the daemon unit still reads its binary from the new shim', () => {
  assert.deepEqual(resolveHostdCommand({}, { shimBody: posixCliShimBody('m', electronCliInvoke('/s/App.AppImage')) }), { exec: '/s/App.AppImage', args: [] });
});
