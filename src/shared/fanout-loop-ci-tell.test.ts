// #1151 — the author hears of a red WITH its re-run. One test per criterion, through the real loop on the dummy fleet (journal + world events).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseScenario, runDummyLoop, type Scenario } from './fanout-loop-dummy.ts';
import { eventsFile, readEvents, type LoopEvent } from './fanout-loop-events.ts';
import { readLoopState } from './fanout-loop-side.ts';
import type { Ev } from './fanout-loop-judge.ts';

const made: string[] = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

const ticket = (id: string, dependsOn: string[] = []) => ({ id, dependsOn, spec: `spec/${id}.md` });
const AUTHOR_WAITS = [{ do: 'code' }, { do: 'nominate' }, { do: 'fix', afterMs: 25 * 60_000 }];
async function loop(i: { ci: Record<string, string[]>; tickets?: ReturnType<typeof ticket>[]; agents?: Record<string, unknown>; timing?: Record<string, number> }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fanout-ci-tell-'));
  made.push(home);
  const scenario: Scenario = parseScenario({ version: 1, run: 'ci-tell', repo: { tickets: i.tickets ?? [ticket('T1')] }, ci: i.ci, ...(i.agents ? { agents: i.agents } : {}), ...(i.timing ? { timing: i.timing } : {}) });
  const r = await runDummyLoop({ home, scenario, options: { stallMs: 3 * 3_600_000, maxPasses: 3000 } });
  const journal: LoopEvent[] = readEvents(eventsFile(home, 'ci-tell')).events;
  const world = (ev: string, id?: string): Ev[] => r.world.events.filter((e) => e.ev === ev && (id === undefined || e.ticket === id));
  return { r, journal, world, state: () => readLoopState(home, 'ci-tell')! };
}
const orders = (j: LoopEvent[], order: string, id = 'T1') => j.filter((e) => e.kind === 'order' && e.order === order && e.ticket === id);
const reruns = (j: LoopEvent[], id = 'T1') => j.filter((e) => e.kind === 'ci-rerun' && e.ticket === id);

test('#1151 c1: first settled red — the re-run and the message leave in the same pass, and the message says a re-run is going', async () => {
  const { r, journal, world } = await loop({ ci: { T1: ['red:test', 'green'] } });
  const [re] = reruns(journal);
  const [told] = orders(journal, 'ci');
  assert.equal(told.pass, re.pass);
  const [msg] = world('ci-told', 'T1');
  assert.match(String(msg.text), /Check: test\n```\nFAIL test/);
  assert.match(String(msg.text), /re-run of the red jobs is going/);
  assert.equal(r.result.exit, 0);
});

test('#1151 c2: the re-run ends green on the same head — the check is listed flaky and the author gets ONE message to ignore the red', async () => {
  const { r, world, state } = await loop({ ci: { T1: ['red:test', 'green'] } });
  assert.equal(r.result.exit, 0);
  assert.deepEqual(r.result.report.flaky, ['T1/test']);
  assert.deepEqual(state().tickets.T1.ci?.flaky, ['test']);
  const cleared = world('ci-cleared', 'T1');
  assert.equal(cleared.length, 1);
  assert.match(String(cleared[0].text), /test ended green — that red was flaky, ignore it: nothing to fix/);
  assert.equal(world('ci-told', 'T1').length, 1);
});

test('#1151 c3: the re-run ends red with the same failure on the same head — no second message, the ticket is not parked', async () => {
  const { r, journal, world } = await loop({ ci: { T1: ['red:test', 'red:test', 'green'] }, agents: { T1: { implementer: AUTHOR_WAITS } } });
  assert.equal(journal.filter((e) => e.kind === 'skip' && e.reason === 'ci-red-already-told').length, 1, 'the re-run\'s red was read and judged');
  assert.equal(world('ci-told', 'T1').length, 1);
  assert.equal(world('ci-cleared', 'T1').length, 0);
  assert.equal(journal.filter((e) => e.kind === 'park').length, 0);
  assert.equal(r.result.exit, 0);
  assert.deepEqual(r.result.report.merged, ['T1']);
});

test('#1151 c4: the author pushes before the re-run ends — the old head\'s result sends nothing', async () => {
  // CI takes 20 min; the fix lands 30 min after the nomination: after the first red (~20 min), before the re-run ends (~40 min)
  const { r, journal, world, state } = await loop({ ci: { T1: ['red:test', 'green', 'green'] }, timing: { ciMs: 20 * 60_000 }, agents: { T1: { implementer: [{ do: 'code' }, { do: 'nominate' }, { do: 'fix', afterMs: 30 * 60_000 }] } } });
  const runs = world('ci-start', 'T1');
  const [push] = world('fix', 'T1');
  assert.equal(reruns(journal).length, 1);
  assert.ok(Number(push.t) < Number(runs[1].doneAt), 'the push came while the re-run was still going');
  assert.equal(world('ci-told', 'T1').length, 1);
  assert.equal(world('ci-cleared', 'T1').length, 0, 'the old head ended green: nothing is sent about it');
  assert.deepEqual(state().tickets.T1.ci?.flaky, []);
  assert.equal(r.result.exit, 0);
});

test('#1151 c5: the same check red on two pull requests is the environment once re-run — the run pauses, no author is told', async () => {
  const { r, journal, world } = await loop({ ci: { T1: ['red:build', 'red:build'], T2: ['red:build', 'red:build'] }, tickets: [ticket('T1'), ticket('T2')] });
  assert.equal(journal.filter((e) => e.kind === 'pause' && e.by === 'ci').length, 1);
  assert.equal(r.result.report.waited.length, 1);
  assert.equal(world('ci-told').length, 0);
  assert.equal(world('ci-cleared').length, 0);
  assert.equal(r.result.exit, 0);
});

test('#1151 c6: a red carried from an upstream sends nothing', async () => {
  // T2 depends on T1, whose red (and re-run) is still going when T2's own CI comes back red
  const { journal, world } = await loop({ ci: { T1: ['red:test', 'green'], T2: ['red:test', 'green'] }, tickets: [ticket('T1'), ticket('T2', ['T1'])], timing: { ciMs: 30 * 60_000 } });
  const carried = journal.filter((e) => e.kind === 'skip' && e.reason === 'ci-red-carried-from-upstream' && e.ticket === 'T2');
  assert.ok(carried.length > 0, 'the carried red did happen');
  assert.equal(world('ci-told', 'T1').length, 1, 'the upstream author is told of its own red');
  const [upstreamMerge] = world('merge', 'T1');
  assert.ok(world('ci-told', 'T2').every((e) => Number(e.t) >= Number(upstreamMerge.t)), 'nothing sent while the red was carried');
});

test('#1151 c7a MUST-FAIL: the author told only after the re-run — the message is out before the re-run has a result', async () => {
  const { world } = await loop({ ci: { T1: ['red:test', 'green'] } });
  const rerun = world('ci-start', 'T1')[1];
  const [msg] = world('ci-told', 'T1');
  assert.ok(Number(msg.t) < Number(rerun.doneAt), `told at ${msg.t}, the re-run ends at ${rerun.doneAt}`);
});

test('#1151 c7b MUST-FAIL: a ticket parked because its re-run repeated the red it was just told about', async () => {
  // the author does not push for a long while: the confirmed red stays on the head, pass after pass
  const { journal, state } = await loop({ ci: { T1: ['red:test', 'red:test', 'green'] }, agents: { T1: { implementer: [{ do: 'code' }, { do: 'nominate' }, { do: 'fix', afterMs: 45 * 60_000 }] } } });
  assert.equal(journal.filter((e) => e.kind === 'park' && e.cause === 'ci').length, 0);
  assert.equal(state().tickets.T1.status, 'merged');
  assert.equal(orders(journal, 'ci').length, 1);
});
