// #1164 criterion 8: the runs of the hidden-view measurement rig on this build (A2 = hidden views parked outside the window, A0 = none), judged by its own limits.
// Idle pages at 8 and 40 views only: the heavy-page limit (M2) and N=160 (where the CPU limit applies) were not re-measured.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { computeChecks, type CostRun } from './hidden-view-cost.ts';

const lines = fs.readFileSync(new URL('../../docs/evidence/1164-hidden-view-cost.jsonl', import.meta.url), 'utf8').trim().split('\n');
const runs = lines.map((l) => JSON.parse(l) as CostRun);
// the judge reads memory and frames from the 'main' set; these runs were recorded as 'a2'
const checks = computeChecks(runs.map((r) => ({ ...r, set: 'main' as const })), 'A2');

test('idle hidden tabs draw no frame and stay within the memory limits at 8 and 40 views', () => {
  const judged = checks.filter((c) => c.page === 'idle' && (c.n === 8 || c.n === 40) && ['M1', 'G1-frames', 'G1-crash'].includes(c.id));
  assert.deepEqual(judged.map((c) => `${c.id}@${c.n}`).sort(), ['G1-crash@40', 'G1-crash@8', 'G1-frames@40', 'G1-frames@8', 'M1@40', 'M1@8']);
  assert.deepEqual(judged.filter((c) => !c.ok), []);
});
