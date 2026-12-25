// #1179 — an Orchestra update under a running vague. The Boucle keeps the code it started with; its members get the new CLI, which writes the SAME state file.
// Here "the newer version" is that file with fields this build does not know, written into a live run of the dummy fleet.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseScenario, runDummyLoop, type Dummy, type Scenario } from './fanout-loop-dummy.ts';
import { eventsFile, readEvents } from './fanout-loop-events.ts';
import { readLoopState } from './fanout-loop-side.ts';
import { dispatchFanoutAcceptance, type AcceptanceHostDeps } from './fanout-acceptance-host.ts';
import { applyTicketPatch, newState, parseState, readState, stateFile, updateState } from './fanout-state.ts';

const made: string[] = [];
const tmp = (): string => { const d = fs.mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'fanout-skew-')); made.push(d); return d; };
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const MIN = 60_000;
const OPTIONS = { stallMs: 60 * MIN, maxPasses: 1500 };
const scenario = (run: string): Scenario => parseScenario({ version: 1, run, repo: { tickets: [{ id: 'T1', dependsOn: [], spec: 'spec/T1.md' }, { id: 'T2', dependsOn: ['T1'], spec: 'spec/T2.md' }] } });

type Json = Record<string, any>;
const readJson = (file: string): Json => JSON.parse(fs.readFileSync(file, 'utf8')) as Json;
/** every RECORD of a state document (not the id-keyed maps): where a newer version may add a field */
function records(doc: Json): Array<[string, Json]> {
  const out: Array<[string, Json]> = [['state', doc]];
  const add = (where: string, v: unknown): void => { if (v && typeof v === 'object' && !Array.isArray(v)) out.push([where, v as Json]); };
  const each = (where: string, v: unknown): void => { if (Array.isArray(v)) v.forEach((x, i) => add(`${where}[${i}]`, x)); };
  add('plan', doc.plan); add('loopPlan', doc.loopPlan); each('contracts', doc.contracts); each('choices', doc.choices); each('openPoints', doc.openPoints);
  for (const [id, t] of Object.entries(doc.tickets as Record<string, Json>)) {
    add(id, t); add(`${id}.start`, t.start); add(`${id}.iface`, t.iface); each(`${id}.iface.entries`, t.iface?.entries);
    add(`${id}.ci`, t.ci); add(`${id}.ci.rerun`, t.ci?.rerun); add(`${id}.ci.told`, t.ci?.told); add(`${id}.ci.notice`, t.ci?.notice);
    add(`${id}.review`, t.review); add(`${id}.review.reviewer`, t.review?.reviewer); each(`${id}.review.briefs`, t.review?.briefs); each(`${id}.reviews`, t.reviews);
    for (const [k, f] of Object.entries((t.findings ?? {}) as Json)) add(`${id}.findings.${k}`, f);
  }
  return out;
}
/** what the newer CLI does: it rewrites the file with a field of its own in every record */
function writeNewer(file: string): number {
  if (!fs.existsSync(file)) return 0;
  const doc = readJson(file);
  const all = records(doc);
  for (const [, r] of all) r.addedByNewer ??= { at: 'later' };
  fs.writeFileSync(file, JSON.stringify(doc));
  return all.length;
}

test('a newer CLI records into a running vague: the Boucle goes on, releases nobody before its end, restarts no ticket, and its own writes keep the fields it does not know', async () => {
  const home = tmp(), file = stateFile(home, 'skew');
  let written = 0;
  const r = await runDummyLoop({ home, scenario: scenario('skew'), options: OPTIONS, wrap: (d) => ({ ...d, sleep: async (ms: number) => { written = Math.max(written, writeNewer(file)); return d.sleep(ms); } }) });
  assert.ok(written > 8, `the newer version wrote ${written} records`);
  assert.equal(r.result.exit, 0, r.log.slice(-5).join('\n'));
  assert.deepEqual(r.violations, []);
  assert.equal(r.world.events.filter((e) => e.ev === 'run-ended').length, 1);
  assert.equal(r.world.events.filter((e) => e.ev === 'spawn').length, 2, 'one implementer per ticket');
  const doc = readJson(file);
  const lost = records(doc).filter(([, v]) => v.addedByNewer === undefined).map(([w]) => w);
  assert.deepEqual(lost, [], 'every record kept the newer field through the last write');
});

test('a field this build does not know survives its next write — and a field this build removes does not come back', () => {
  const home = tmp(), file = stateFile(home, 'keep');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const at = '2026-12-01T00:00:00.000Z';
  fs.writeFileSync(file, JSON.stringify({ version: 2, run: 'keep', target: 'main', repo: null, updatedAt: at, reconciledAt: null, newTop: 1, pause: { at, reason: 'x', check: null, prs: [] }, tickets: { T1: { status: 'started', newTicket: [1], ci: { head: 'a'.repeat(40), rerun: null, told: null, reruns: 0, seen: [], tells: {}, flaky: [], env: [], newCi: 'n' } } } }));
  updateState(file, (s) => { const { pause: _p, ...rest } = s!; return rest; });
  const doc = readJson(file);
  assert.equal(doc.newTop, 1);
  assert.deepEqual(doc.tickets.T1.newTicket, [1]);
  assert.equal(doc.tickets.T1.ci.newCi, 'n');
  assert.equal('pause' in doc, false);
});

test('the plan schemas, a switch and a bare finding tolerate a newer field too, and keep it', () => {
  const file = stateFile(tmp(), 'deep');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const at = '2026-12-01T00:00:00.000Z';
  const entry = { name: 'A.api', kind: 'function', shape: '() => void', where: { path: 'src/a.ts', new: false, newWhere: 1 }, newEntry: 2 };
  fs.writeFileSync(file, JSON.stringify({ version: 2, run: 'deep', target: 'main', updatedAt: at, switches: { newSwitch: 'on' }, contracts: [{ id: 'c-a', owner: 'T1', must: 'x', consumers: ['T2'], trigger: { kind: 'state', name: 'A.x', read: ['A.x'], newTrigger: 3 } }], tickets: { T1: { iface: { version: 1, entries: [entry], history: [] }, findings: { F1: { severity: 'MINOR', newFinding: 4 } } }, T2: {} } }));
  updateState(file, (s) => s!);
  const doc = readJson(file);
  assert.deepEqual([doc.switches.newSwitch, doc.contracts[0].trigger.newTrigger, doc.tickets.T1.iface.entries[0].newEntry, doc.tickets.T1.iface.entries[0].where.newWhere, doc.tickets.T1.findings.F1.newFinding], ['on', 3, 2, 1, 4]);
});

test('the reverse: a state an older CLI wrote (no field added since) is read', () => {
  const file = stateFile(tmp(), 'old');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 2, run: 'old', target: 'main', updatedAt: '2026-12-01T00:00:00.000Z', tickets: { T1: { status: 'started', ci: { head: 'a'.repeat(40), rerun: null, told: null } } } }));
  assert.equal(readState(file)!.tickets.T1.ci!.notice, null);
});

test('a state that is really corrupt is still refused, with the reason', () => {
  const file = stateFile(tmp(), 'bad');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const base = { version: 2, run: 'bad', target: 'main', updatedAt: '2026-12-01T00:00:00.000Z' };
  for (const [doc, why] of [
    ['{"version":2,', /is not valid JSON/],
    [{ ...base, tickets: { T1: { head: 'nope', added: 1 } } }, /head \(7-40 lowercase hex\)/],
    [{ ...base, tickets: { T1: { status: 'teleported' } } }, /status must be one of/],
    [{ ...base, version: 3, tickets: {} }, /unsupported state version 3/],
    [{ ...base }, /tickets missing/],
  ] as const) {
    fs.writeFileSync(file, typeof doc === 'string' ? doc : JSON.stringify(doc));
    assert.throws(() => readState(file), why);
  }
  // only the FILE is read that way: a document validated in memory (this build's own write, a patch) stays strict
  assert.throws(() => parseState({ ...base, tickets: {}, added: 1 }), /unknown field "added"/);
});

test('a Boucle run again after a crash on an unreadable state reopens its run and takes back the SAME members', async () => {
  const home = tmp(), file = stateFile(home, 'again');
  let saved: string | null = null, sleeps = 0, dummy: Dummy | null = null;
  await assert.rejects(runDummyLoop({
    home, scenario: scenario('again'), options: OPTIONS,
    wrap: (d) => (dummy = { ...d, sleep: async (ms: number) => { await d.sleep(ms); if (++sleeps === 2) { saved = fs.readFileSync(file, 'utf8'); fs.writeFileSync(file, '{"version":2,'); } } }),
  }), /is not valid JSON/);
  const d = dummy! as Dummy;
  assert.equal(d.world.ended, true, 'the host closed the run and released the members');
  fs.writeFileSync(file, saved!); // what the version that wrote it reads
  assert.equal(readLoopState(home, 'again')!.loop.ended, undefined, 'the crash left no end mark');
  const before = Object.values(readState(file)!.tickets).map((t) => t.implementer).filter(Boolean);
  assert.ok(before.length, 'members were recorded before the crash');
  const r = await runDummyLoop({ home, scenario: scenario('again'), options: OPTIONS, wrap: () => ({ ...d, sleep: (ms: number) => d.sleep(ms) }) });
  assert.equal(r.result.exit, 0, r.log.slice(-8).join('\n'));
  const begun = d.world.events.filter((e) => e.ev === 'run-begun');
  assert.equal(begun.length, 2, 'each run asks the host to open its run'); // the first one too: a no-op there
  assert.deepEqual(begun.at(-1)!.restored, before);
  assert.deepEqual(d.world.events.filter((e) => e.ev === 'resume-order').map((e) => e.ws), before, 'each one is told to go on');
  assert.equal(d.world.events.filter((e) => e.ev === 'spawn').length, 2, 'no member was started afresh');
  assert.ok(!d.world.events.some((e) => e.ev === 'impl-replaced'));
  assert.ok(!r.log.some((l) => /is closed/.test(l)));
});

test('a refused start shows its reason in the pass line', async () => {
  const home = tmp();
  let calls = 0;
  const r = await runDummyLoop({ home, scenario: scenario('refused'), options: OPTIONS, wrap: (d) => ({ ...d, fleet: { ...d.fleet, start: async () => (++calls < 3 ? { started: [], respawned: [], waiting: [], skipped: [], failed: [{ ticket: 'T1', error: 'run refused is closed' }] } : d.fleet.start()) } }) });
  const line = r.log.find((l) => /pass 1 state/.test(l))!;
  assert.match(line, /T1 \S+ waits start — start refused: run refused is closed/);
  assert.equal(r.result.exit, 0);
  assert.ok(!r.log.filter((l) => / state — /.test(l)).at(-1)!.includes('start refused'), 'the reason goes once the start succeeds');
  assert.ok(readEvents(eventsFile(home, 'refused')).events.length > 0);
});

test('the host op `begin` unarchives the asked members of this run — never a live one, never a stranger', async () => {
  const home = tmp();
  updateState(stateFile(home, 'run1'), () => applyTicketPatch(applyTicketPatch(newState('run1', { target: 'main', now: '2026-01-01T00:00:00.000Z' }), 'T1', { implementer: 'ws-gone' }, '2026-01-01T00:00:00.000Z'), 'T2', { implementer: 'ws-live' }, '2026-01-01T00:00:00.000Z'));
  const back: string[] = [];
  const deps = { home, isWorkspace: () => true, isLive: (id: string) => id === 'ws-live', unarchive: async (id: string) => { back.push(id); }, vouches: () => true, reopenRun: () => undefined } as unknown as AcceptanceHostDeps;
  const r = await dispatchFanoutAcceptance({ run: 'run1', from: 'run1', key: 'k', op: 'begin', ids: ['ws-gone', 'ws-live', 'ws-stranger'] }, deps);
  assert.deepEqual(r, { ok: true, op: 'begin', reopened: true, restored: ['ws-gone'] });
  assert.deepEqual(back, ['ws-gone']);
});
