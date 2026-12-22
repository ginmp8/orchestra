import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeFeature, type VerdictFacts } from './feature-verdicts.ts';

const base: VerdictFacts = {
  safetyNet: false,
  mechanism: false,
  countedDays: 90,
  gapInWindow: false,
  ok: 0,
  refused: 0,
  failed: 0,
  rebuilt: 0,
};
const of = (f: Partial<VerdictFacts>) => judgeFeature({ ...base, ...f }).verdict;

test('the clock: 90 counted days give remove-candidate, 89 too-early, never started too-early', () => {
  assert.equal(of({}), 'remove-candidate');
  assert.equal(of({ countedDays: 89 }), 'too-early');
  assert.equal(of({ countedDays: undefined }), 'too-early');
  assert.equal(of({ gapInWindow: true }), 'too-early');
});

test('refused + failed: strictly over 20 % on at least 10', () => {
  assert.equal(of({ ok: 7, refused: 2, failed: 1 }), 'improve');
  assert.equal(of({ ok: 8, failed: 2 }), 'ok');
  assert.equal(of({ ok: 6, failed: 3 }), 'ok');
  assert.equal(of({ ok: 7, failed: 3, rebuilt: 100 }), 'improve');
});

test('median: above 1 s AND at least doubled', () => {
  const m = (before30: number, last30: number) => of({ ok: 1, medianMs: { before30, last30 } });
  assert.equal(m(800, 1700), 'improve');
  assert.equal(m(200, 600), 'ok');
  assert.equal(m(900, 1700), 'ok');
  assert.equal(m(400, 1000), 'ok');
  assert.equal(m(1000, 2000), 'improve');
  assert.equal(of({ ok: 1, medianMs: { before30: undefined, last30: 5000 } }), 'ok');
});

test('a mécanisme is judged on firings that had or missed their effect', () => {
  const mech = (effect: number, noEffect: number, total = effect + noEffect) =>
    of({ mechanism: true, firings: { effect, noEffect, total } });
  assert.equal(mech(7, 3), 'improve');
  assert.equal(mech(8, 2), 'ok');
  assert.equal(mech(6, 3, 30), 'ok');
  assert.equal(mech(0, 0, 4), 'ok');
  assert.equal(mech(0, 0, 0), 'remove-candidate');
  // pending and unknown firings (in `total` only) do not dilute the rate
  assert.equal(mech(7, 3, 30), 'improve');
  // a mécanisme is never judged on a duration
  const slow = { before30: 800, last30: 1700 };
  assert.equal(of({ mechanism: true, firings: { effect: 1, noEffect: 0, total: 1 }, medianMs: slow }), 'ok');
});

test('precedence: safety-net, improve, too-early, remove-candidate', () => {
  assert.equal(of({ safetyNet: true, mechanism: true }), 'safety-net');
  const failing = { effect: 0, noEffect: 10, total: 10 };
  assert.equal(of({ safetyNet: true, mechanism: true, firings: failing }), 'safety-net');
  assert.equal(of({ countedDays: 3, ok: 5, failed: 5 }), 'improve');
  assert.equal(of({ rebuilt: 4 }), 'ok');
  assert.equal(of({ rebuilt: 4, countedDays: 10 }), 'too-early');
});
