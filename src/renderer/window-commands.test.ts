// #1187 — what the window does with a command's order.
import test from 'node:test';
import assert from 'node:assert/strict';
import { answerWindowCommand, PREF_LIMITS, runWindowCommand, type WindowCommandDeps } from './window-commands.ts';
import { DENSITY_LIMITS } from './sidebar-density.ts';
import { TRANSCRIPT_LIMITS } from './transcript-density.ts';
import { SETTINGS_KEYS } from '../shared/cli-settings-keys.ts';
import type { WindowPrefs } from '../shared/window-verbs.ts';

function world() {
  const log: string[] = [];
  const open = new Set<string>();
  const prefs: WindowPrefs = { sound: 'knock', sidebar: { font: 11.5, rowH: 28, gap: 2 }, transcript: { font: 14, col: 1600 }, voiceDictionary: '' };
  const deps: WindowCommandDeps = {
    isPanelOpen: (w) => open.has(w),
    setPanelOpen: (w, o) => void (o ? open.add(w) : open.delete(w)),
    setDesignArmed: (w, a) => void log.push(`armed ${w} ${a}`),
    addDesignPick: (w, p) => void log.push(`pick ${w} ${p.selector}`),
    refresh: (w) => void log.push(`refresh ${w}`),
    prefs: () => prefs,
    soundIds: () => ['knock', 'none'],
    setSound: (id) => void (prefs.sound = id),
    setSidebar: (s) => void (prefs.sidebar = s),
    setTranscript: (t) => void (prefs.transcript = t),
    setVoiceDictionary: (v) => void (prefs.voiceDictionary = v),
  };
  return { deps, open, log, prefs };
}

test('panel, design and refresh orders', () => {
  const w = world();
  runWindowCommand({ kind: 'panel', wsId: 'a', open: true }, w.deps);
  assert.equal(runWindowCommand({ kind: 'panel-open', wsId: 'a' }, w.deps), true);
  runWindowCommand({ kind: 'panel', wsId: 'a', open: false }, w.deps);
  assert.equal(runWindowCommand({ kind: 'panel-open', wsId: 'a' }, w.deps), false);
  runWindowCommand({ kind: 'design-picked', wsId: 'a', pick: { selector: 'h1' } as never }, w.deps);
  runWindowCommand({ kind: 'refresh', what: 'browser-profiles' }, w.deps);
  assert.deepEqual(w.log, ['pick a h1', 'armed a false', 'refresh browser-profiles']);
});

test('preferences: written through the window\'s own setters; out of range and unknown are refused', () => {
  const w = world();
  runWindowCommand({ kind: 'prefs-set', key: 'sound', value: 'none' }, w.deps);
  runWindowCommand({ kind: 'prefs-set', key: 'sidebar.row-height', value: 24 }, w.deps);
  runWindowCommand({ kind: 'prefs-set', key: 'transcript.column', value: 900 }, w.deps);
  runWindowCommand({ kind: 'prefs-set', key: 'voice-dictionary', value: 'PR, Slack' }, w.deps);
  assert.deepEqual(w.prefs, { sound: 'none', sidebar: { font: 11.5, rowH: 24, gap: 2 }, transcript: { font: 14, col: 900 }, voiceDictionary: 'PR, Slack' });
  for (const [key, value, says] of [['sound', 'boom', /no sound/], ['sidebar.font', 99, /10…14/], ['nope', 1, /no window preference/]] as const) {
    const r = answerWindowCommand({ id: 1, command: { kind: 'prefs-set', key, value } }, w.deps);
    assert.ok(!r.ok && says.test(r.error ?? ''), `${key}: ${r.error}`);
  }
});

test('the limits are the sliders\' own, in the CLI key table too', () => {
  for (const [key, l] of Object.entries(PREF_LIMITS)) {
    const limits = l.group === 'sidebar' ? DENSITY_LIMITS : TRANSCRIPT_LIMITS;
    const real = (limits as Record<string, { min: number; max: number }>)[l.field];
    assert.deepEqual([l.min, l.max], [real.min, real.max], key);
    const row = SETTINGS_KEYS.find((k) => k.key === `ui.${key}`)!;
    assert.deepEqual([row.min, row.max], [real.min, real.max], `ui.${key}`);
  }
});
