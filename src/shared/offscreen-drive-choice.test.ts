// #1164 criterion 1 — the choice of the out-of-sight drive mechanism is what the committed measurement says, and the docs carry it. Raw lines come from
// scripts/measure-offscreen-drive.sh (one fresh Electron per mechanism); this test re-judges them, so a doc that drifts from the numbers turns red.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

interface Scenario {
  capture: { capturePage?: string; twice?: string };
  input?: { clicks?: number; value?: string };
  navigate?: { capturePage?: string };
  navigateInput?: { clicks?: number };
  screen?: { magentaShare: number };
}
interface Line { arm: string; electron: string; scenarios: Record<string, Scenario>; idle?: { timersPerS: number } }

const root = new URL('../../', import.meta.url);
const lines = readFileSync(new URL('docs/evidence/1164-offscreen-drive.jsonl', root), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Line);
/** The latest run of each (mechanism, Electron major). */
const runs = new Map(lines.map((l) => [`${l.arm}@${l.electron.split('.')[0]}`, l]));
const SCENARIOS = ['displayed', 'away', 'dpms', 'lock'];
/** The human window is magenta: this share of the screen shows it when nothing of the page does. */
const NOTHING_LEAKS = 0.939;

/** Why this run does not meet the ticket, or [] when it does. */
function failures(l: Line): string[] {
  const why: string[] = [];
  for (const name of SCENARIOS) {
    const s = l.scenarios[name];
    if (!s) { why.push(`${name}: not measured`); continue; }
    if ((s.capture.twice ?? s.capture.capturePage) !== 'fresh') why.push(`${name}: capture`);
    if (s.navigate?.capturePage !== 'fresh') why.push(`${name}: capture after a navigation`);
    if (s.input?.clicks !== 1 || s.input.value !== 'hello') why.push(`${name}: click / type`);
    if (s.navigateInput?.clicks !== 1) why.push(`${name}: click after a navigation`);
  }
  const share = l.scenarios.displayed?.screen?.magentaShare;
  if (share === undefined || Math.abs(share - NOTHING_LEAKS) > 0.002) why.push('shows on the screen');
  if (!l.idle || l.idle.timersPerS > 2) why.push('idle page not throttled');
  return why;
}
const run = (arm: string, major = 45): Line => {
  const l = runs.get(`${arm}@${major}`);
  assert.ok(l, `no measured run of ${arm} on Electron ${major}`);
  return l;
};

test('the chosen mechanism (parked outside the window, shown only for an action) passes every scenario on Electron 45', () => {
  assert.deepEqual(failures(run('off-neg-wake')), []);
});

test('every other mechanism measured fails at least one requirement — the reason it was not chosen', () => {
  for (const arm of ['view-hidden', 'view-detached', 'hidden-window', 'osr-window', 'osr-view-attached', 'view-under', 'off-neg', 'off-px']) {
    assert.ok(failures(run(arm)).length > 0, `${arm} meets everything: it should have been considered`);
  }
  assert.ok(failures(run('osr-window')).includes('idle page not throttled'), 'offscreen rendering is rejected for never being idle');
  assert.ok(failures(run('view-under')).includes('shows on the screen'));
});

test('the chosen mechanism needs the upgrade to 45: it fails on Electron 33', () => {
  assert.ok(failures(run('off-neg-wake', 33)).some((w) => w.endsWith('capture')));
});

test('the docs hold the measurement, the choice and why', () => {
  const doc = readFileSync(new URL('docs/codebase-map/browser-panel.md', root), 'utf8');
  const at = doc.indexOf('### Measurement: which mechanism paints a never-shown page');
  assert.ok(at > 0, 'the measurement section is there');
  const section = doc.slice(at, doc.indexOf('\n## ', at));
  for (const mechanism of ['offscreen rendering', 'visible view under the UI', 'attached + `setVisible(false)`', 'detached view', '(parked)']) assert.ok(section.includes(mechanism), mechanism);
  assert.match(section, /\*\*chosen\*\*/);
  assert.match(section, /rejected:/);
  assert.match(section, /docs\/evidence\/1164-offscreen-drive\.jsonl/);
});
