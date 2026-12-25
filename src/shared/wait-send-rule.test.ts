// #1139 — the send rule as a table: seen, delay (from the opening or from leaving), quiet hours in local time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideWaitSend, inQuietHours, nextQuietEnd, parseClock, WAIT_LEAVE_SETTLE_MS, type WaitSendSettings } from './wait-send-rule.ts';

const at = (h: number, m = 0, day = 5): number => new Date(2026, 0, day, h, m).getTime();
const min = 60_000;
const s = (over: Partial<WaitSendSettings> = {}): WaitSendSettings => ({ waitDelayMin: 0, quietStart: '22:00', quietEnd: '08:00', ...over });

test('quiet hours: across midnight, inside one day, and none when both times are equal', () => {
  const night = s();
  for (const [t, quiet] of [[at(21, 59), false], [at(22, 0), true], [at(23, 59), true], [at(0, 0, 6), true], [at(3, 0), true], [at(7, 59), true], [at(8, 0), false], [at(12), false]] as const) {
    assert.equal(inQuietHours(t, night), quiet, new Date(t).toTimeString());
  }
  const noon = s({ quietStart: '12:00', quietEnd: '14:00' });
  assert.deepEqual([11, 12, 13, 14].map((h) => inQuietHours(at(h), noon)), [false, true, true, false]);
  assert.equal(inQuietHours(at(3), s({ quietStart: '00:00', quietEnd: '00:00' })), false);
});

test('the next quiet end is tonight or tomorrow morning', () => {
  assert.equal(nextQuietEnd(at(23), '08:00'), at(8, 0, 6));
  assert.equal(nextQuietEnd(at(3), '08:00'), at(8));
  assert.equal(nextQuietEnd(at(8), '08:00'), at(8, 0, 6));
});

test('a clock is HH:MM', () => {
  assert.equal(parseClock('08:05'), 485);
  assert.equal(parseClock('8:00'), 480);
  for (const bad of ['24:00', '08:60', '8h', '', 8, undefined]) assert.equal(parseClock(bad), null, String(bad));
});

test('seen beats everything; the delay runs from the opening, then from leaving; quiet hours hold what is due', () => {
  const noon = at(12);
  assert.deepEqual(decideWaitSend({ now: noon, openedAt: noon, seen: true, settings: s() }), { send: false, why: 'seen' });
  assert.deepEqual(decideWaitSend({ now: noon, openedAt: noon, seen: false, settings: s() }), { send: true });
  const delayed = s({ waitDelayMin: 10 });
  assert.deepEqual(decideWaitSend({ now: noon + 9 * min, openedAt: noon, seen: false, settings: delayed }), { send: false, why: 'delay', notBefore: noon + 10 * min });
  assert.deepEqual(decideWaitSend({ now: noon + 10 * min, openedAt: noon, seen: false, settings: delayed }), { send: true });
  // Left 8 minutes after the opening: the delay starts again there.
  assert.deepEqual(decideWaitSend({ now: noon + 12 * min, openedAt: noon, leftAt: noon + 8 * min, seen: false, settings: delayed }), { send: false, why: 'delay', notBefore: noon + 18 * min });
  assert.deepEqual(decideWaitSend({ now: noon + 18 * min, openedAt: noon, leftAt: noon + 8 * min, seen: false, settings: delayed }), { send: true });
  // With no delay, a workspace just left is left a moment: a focus flicker sends nothing.
  assert.equal(decideWaitSend({ now: noon, openedAt: noon - min, leftAt: noon, seen: false, settings: s() }).send, false);
  assert.deepEqual(decideWaitSend({ now: noon + WAIT_LEAVE_SETTLE_MS, openedAt: noon - min, leftAt: noon, seen: false, settings: s() }), { send: true });
  assert.deepEqual(decideWaitSend({ now: at(3), openedAt: at(2), seen: false, settings: s() }), { send: false, why: 'quiet', notBefore: at(8) });
});
