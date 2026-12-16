// #462: the app never hosts — with no live host it starts the daemon (the unit when it can drive it, else the foreground mode), or says why it did not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { decideAppDaemonStart, type AppDaemonStartInput } from './app-daemon-start.ts';

const base: AppDaemonStartInput = { platform: 'linux', lockVerdict: 'host', noAutostart: false, customHome: false, appImage: '/a/App.AppImage', userSystemd: true, unit: 'none' };

test('free lock + AppImage + user systemd: the unit (installed when absent, started when ours)', () => {
  assert.deepEqual(decideAppDaemonStart(base), { start: 'unit', install: true });
  assert.deepEqual(decideAppDaemonStart({ ...base, unit: 'ours' }), { start: 'unit', install: false });
});

test('anything the unit cannot serve falls to the detached foreground daemon — never to hosting in the app', () => {
  for (const p of [{ customHome: true }, { platform: 'darwin' }, { appImage: '' }, { userSystemd: false }, { unit: 'foreign' as const }]) {
    assert.deepEqual(decideAppDaemonStart({ ...base, ...p }), { start: 'foreground' }, JSON.stringify(p));
  }
});

test('a live host or ORCHESTRA_NO_AUTOSTART: nothing is started, with the reason', () => {
  const no = (p: Partial<AppDaemonStartInput>, re: RegExp): void => {
    const d = decideAppDaemonStart({ ...base, ...p });
    assert.equal(d.start, false, JSON.stringify(p));
    assert.match((d as { why: string }).why, re);
  };
  no({ lockVerdict: 'client' }, /already holds/);
  no({ lockVerdict: 'exit' }, /already holds/);
  no({ noAutostart: true }, /NO_AUTOSTART/);
});

test('MUST-FAIL arm: the decision is not a constant — a free lock WITH autostart starts something, so the « nothing started » cases above are measured, not assumed', () => {
  assert.notEqual(decideAppDaemonStart(base).start, false);
  assert.notEqual(decideAppDaemonStart({ ...base, customHome: true }).start, false);
});
