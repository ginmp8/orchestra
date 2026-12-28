// A run over SEVERAL repositories is the same Boucle: EVERY dummy scenario is run twice — as it is, then with its tickets spread over two repositories and the run's own forge / git ports booby-trapped.
// Same exit, same merged / parked tickets, same judge findings, and not one call through the run's own ports (a step that forgot its ticket's repository would use them).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseScenario, runDummyLoop, type Scenario } from './fanout-loop-dummy.ts';

const dir = path.join(path.dirname(new URL(import.meta.url).pathname), 'fanout-loop-scenarios');
const made: string[] = [];
const tmp = (): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fanout-multi-')); made.push(d); return d; };
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

/** Tickets joined by a dependency share a repository (a dependency across two is refused): the groups alternate between the two. */
function spread(sc: Scenario): (ticket: string) => string {
  const root = new Map(sc.repo.tickets.map((t) => [t.id, t.id]));
  const find = (x: string): string => (root.get(x) === x || !root.has(x) ? x : find(root.get(x)!));
  for (const t of sc.repo.tickets) for (const d of t.dependsOn) if (root.has(d)) root.set(find(t.id), find(d));
  const groups = [...new Set(sc.repo.tickets.map((t) => find(t.id)))];
  return (ticket) => (groups.indexOf(find(ticket.replace(/-op\d+$/, ''))) % 2 ? 'o/design' : 'o/app');
}

const summary = (r: Awaited<ReturnType<typeof runDummyLoop>>) => ({
  exit: r.result.exit,
  merged: [...r.result.report.merged].sort(),
  parked: r.result.report.parked.map((p) => `${p.ticket}:${p.cause}`).sort(),
  violations: r.violations.map((v) => `${v.rule}:${v.ticket ?? ''}`).sort(),
});

for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
  test(`multi-repo: scenario ${file} ends as the single-repository run does`, async () => {
    const load = (): Scenario => parseScenario(JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')));
    const options = { stallMs: 30 * 60_000, maxPasses: 1500 };
    const run = async (repos?: Parameters<typeof runDummyLoop>[0]['repos']) => {
      try { return { got: summary(await runDummyLoop({ home: tmp(), scenario: load(), options, ...(repos ? { repos } : {}) })) }; }
      catch (e) { return { threw: (e as Error).constructor.name }; } // a scenario that ends in a refusal or a killed loop does so in both
    };
    const one = await run();
    const missed: string[] = [];
    const two = await run({ of: file === 'ci-env.json' ? () => 'o/app' : spread(load()), missed }); // ci-env: its two red pull requests stay in ONE repository (the environment rule is per repository, below)
    assert.deepEqual([...new Set(missed)], [], 'a step used the run\'s own ports');
    assert.deepEqual(two, one);
  });
}

test('multi-repo: the same check red on two pull requests pauses the run only when they are in the SAME repository', async () => {
  const load = (): Scenario => parseScenario(JSON.parse(fs.readFileSync(path.join(dir, 'ci-env.json'), 'utf8')));
  const paused = async (of: (ticket: string) => string): Promise<boolean> => (await runDummyLoop({ home: tmp(), scenario: load(), options: { stallMs: 30 * 60_000, maxPasses: 1500 }, repos: { of, missed: [] } })).log.some((l) => /ci: PAUSE/.test(l));
  assert.equal(await paused(() => 'o/app'), true);
  assert.equal(await paused((t) => (t === 'T2' ? 'o/design' : 'o/app')), false, 'red in two repositories is two failures, not one environment');
});
