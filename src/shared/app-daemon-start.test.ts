// #461: the app starts the daemon only when the daemon is the chosen host, nobody hosts, and the unit is ours to drive.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decideAppDaemonStart, type AppDaemonStartInput } from './app-daemon-start.ts';

const base: AppDaemonStartInput = { platform: 'linux', fleetHost: 'daemon', lockVerdict: 'host', noAutostart: false, customHome: false, appImage: '/a/App.AppImage', userSystemd: true, unit: 'none' };

test('daemon chosen + free lock + AppImage + user systemd: start (install when no unit, start when ours)', () => {
  assert.deepEqual(decideAppDaemonStart(base), { start: true, install: true });
  assert.deepEqual(decideAppDaemonStart({ ...base, unit: 'ours' }), { start: true, install: false });
});

test('every other case leaves the app hosting, with the reason', () => {
  const no = (p: Partial<AppDaemonStartInput>, re: RegExp): void => {
    const d = decideAppDaemonStart({ ...base, ...p });
    assert.equal(d.start, false, JSON.stringify(p));
    assert.match((d as { why: string }).why, re);
  };
  no({ fleetHost: 'app' }, /fleetHost is 'app'/);
  no({ lockVerdict: 'client' }, /already holds/);
  no({ noAutostart: true }, /NO_AUTOSTART/);
  no({ customHome: true }, /ORCHESTRA_HOME/);
  no({ platform: 'darwin' }, /darwin/);
  no({ appImage: '' }, /AppImage/);
  no({ userSystemd: false }, /systemd/);
  no({ unit: 'foreign' }, /not written by Orchestra/);
});
