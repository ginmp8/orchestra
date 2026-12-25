// #1156 — `orchestra fanout audit` on a run of the loop scenario harness, with and without command records. Invented commands.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runAudit } from './fanout-audit.ts';
import type { FanoutDeps } from './fanout-state.ts';
import { parseScenario, runDummyLoop } from '../shared/fanout-loop-dummy.ts';
import { commandLine, commandsFile, createCommandTracker, type MemberRole } from '../shared/fanout-commands.ts';

const scenarioDir = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'shared', 'fanout-loop-scenarios');
async function dummyRun(t: TestContext): Promise<{ home: string; run: string; audit: (...args: string[]) => string }> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-commands-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const scenario = parseScenario(JSON.parse(fs.readFileSync(path.join(scenarioDir, 'conflict-invisible-replace.json'), 'utf8')));
  await runDummyLoop({ home, scenario, options: { stallMs: 30 * 60_000, maxPasses: 1500 } });
  const run = scenario.run ?? 'dummy-run';
  const audit = (...args: string[]): string => { const r = runAudit([run, ...args], { env: { ORCHESTRA_HOME: home }, cwd: home, now: () => '2026-01-02T00:00:00.000Z' } as unknown as FanoutDeps); assert.equal(r.code, 0, r.stderr); return r.stdout; };
  return { home, run, audit };
}
/** Time `command` through the recorder's own tracker and line writer. */
function record(home: string, run: string, ticket: string, role: MemberRole, at: number, minutes: number, command: string): void {
  const t = createCommandTracker(), id = `c-${role}-${at}`;
  t.onEvent({ type: 'tool-use', toolUseId: id, name: 'Bash', input: { command } }, at);
  const [r] = t.onEvent({ type: 'tool-result', toolUseId: id, content: 'ok' }, at + minutes * 60_000);
  fs.appendFileSync(commandsFile(home, run), commandLine({ ticket, role, ws: role, ...r! }));
}

test('6 / 8. a run with no records says « not measured », never 0 minutes of tests', async (t) => {
  const { audit } = await dummyRun(t);
  const out = audit();
  assert.equal(out.match(/^ {2}commands: not measured$/gm)?.length, 2, 'one per ticket');
  assert.match(out, /^ {2}commands {6}not measured$/m);
  assert.doesNotMatch(out, /tests and checks \d/);
  const json = JSON.parse(audit('--json')) as { summary: { commands: { recorded: boolean; checksMs: number | null; tickets: Record<string, { checksMs: number | null; waitMs: number | null }> } } };
  assert.deepEqual([json.summary.commands.recorded, json.summary.commands.checksMs, json.summary.commands.tickets.T1.checksMs, json.summary.commands.tickets.T1.waitMs], [false, null, null, null]);
});

// The journal of this scenario gives T2: writing 0–16, review 16–17, corrections 17–21, merging 21–22, review 22–27, waiting for CI 27–28 (minutes).
test('5. per ticket and stage: minutes in tests and checks, minutes waiting, the three longest commands of each class; an unrecorded ticket is not measured', async (t) => {
  const { home, run, audit } = await dummyRun(t);
  const t0 = Date.parse('2026-01-01T00:00:00Z'), m = 60_000;
  record(home, run, 'T2', 'implementer', t0 + 1 * m, 5, 'pnpm test');
  record(home, run, 'T2', 'implementer', t0 + 7 * m, 2, 'npm test');
  record(home, run, 'T2', 'implementer', t0 + 10 * m, 1, 'node --test src/invented.test.ts');
  record(home, run, 'T2', 'implementer', t0 + 12 * m, 0.5, 'jest');
  record(home, run, 'T2', 'implementer', t0 + 13 * m, 3, 'sleep 180');
  record(home, run, 'T2', 'implementer', t0 + 18 * m, 1, 'git log');
  record(home, run, 'T2', 'reviewer', t0 + 22 * m, 3, 'npx tsc --noEmit');
  record(home, run, 'T2', 'reviewer', t0 + 25 * m, 1.5, 'sleep 90');
  const out = audit();
  const t2 = out.slice(out.indexOf('TICKET T2'), out.indexOf('RUN SUMMARY'));
  assert.match(t2, /^ {2}commands: tests and checks 11\.5 min, waiting 4\.5 min$/m);
  assert.match(t2, /^ {4}writing +tests and checks 8\.5 min, waiting 3\.0 min$/m);
  assert.match(t2, /^ {4}in review +tests and checks 3\.0 min, waiting 1\.5 min$/m);
  assert.match(t2, /^ {4}in corrections +tests and checks 0\.0 min, waiting 0\.0 min$/m, 'its member was recorded before: a true zero');
  assert.match(t2, /^ {4}longest {9}tests 5\.0 min \(implementer\) · 2\.0 min \(implementer\) · 1\.0 min \(implementer\) \| typecheck 3\.0 min \(reviewer\) \| wait 3\.0 min \(implementer\) · 1\.5 min \(reviewer\) \| other 1\.0 min \(implementer\)$/m);
  assert.match(out, /^TICKET T1[\s\S]*?^ {2}commands: not measured$/m);
  assert.match(out, /^ {2}commands {6}tests and checks 11\.5 min, waiting 4\.5 min over 1 of 2 ticket\(s\) \(the others: not measured\)$/m);
  // --ticket: the ticket's own summary still reads the whole journal for its stages
  assert.match(audit('--ticket', 'T2'), /^ {4}in review +tests and checks 3\.0 min, waiting 1\.5 min$/m);
});

test('5b. a stage whose member has no record is not measured, never 0', async (t) => {
  const { home, run, audit } = await dummyRun(t);
  record(home, run, 'T2', 'implementer', Date.parse('2026-01-01T00:01:00Z'), 5, 'pnpm test');
  const out = audit();
  assert.match(out, /^ {4}writing +tests and checks 5\.0 min, waiting 0\.0 min$/m);
  assert.match(out, /^ {4}in review +not measured$/m);
});
