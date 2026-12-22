// #1050 — one test per acceptance criterion: the BUILT CLI (`orchestra feature import`, then `orchestra feature report`) on a scratch HOME holding
// real-shaped transcripts, the app's store.json naming a second Compte, and the real feature store.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { openFeatureStore } from '../main/feature-store.ts';
import { dayOf, type FeatureReport } from '../shared/feature-report.ts';
import type { ImportResult } from './feature-import.ts';

const CLI = path.resolve(import.meta.dirname, '../../dist-electron/cli.js');
const DAY = 86_400_000;
const NOW = Date.now();
/** Noon UTC, `n` days ago: never astride a day boundary. */
const daysAgo = (n: number): number => Date.parse(`${dayOf(NOW - n * DAY)}T12:00:00Z`);

interface Call { id: string; ago: number; command: string; tool?: string }
/** A transcript line as Claude Code writes it: an assistant message holding the tool call. */
const line = (c: Call): string =>
  JSON.stringify({
    type: 'assistant',
    uuid: `uuid-${c.id}`,
    timestamp: new Date(daysAgo(c.ago)).toISOString(),
    message: { role: 'assistant', content: [{ type: 'text', text: 'Run it: orchestra bus check' }, { type: 'tool_use', id: `toolu_${c.id}`, name: c.tool ?? 'Bash', input: { command: c.command } }] },
  });

function scratch() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'feature-import-'));
  const home = path.join(root, '.orchestra');
  fs.mkdirSync(path.join(home, 'userData', 'orchestra'), { recursive: true });
  fs.writeFileSync(path.join(home, 'userData', 'orchestra', 'store.json'), JSON.stringify({ accounts: [{ id: 'work', label: 'Work', configDir: '~/.claude-work' }] }));
  const env = { PATH: process.env.PATH, HOME: root, ORCHESTRA_HOME: home, ORCHESTRA_SOCK: path.join(root, 'no-host.sock'), ORCHESTRA_NO_AUTOSTART: '1' };
  const cli = (args: string[], extra: Record<string, string> = {}) => spawnSync(process.execPath, [CLI, ...args], { env: { ...env, ...extra }, cwd: root, encoding: 'utf8' });
  return {
    root,
    home,
    cli,
    write(configDir: string, name: string, lines: string[], tail = '\n'): string {
      const file = path.join(root, configDir, 'projects', '-home-me-repo', name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${lines.join('\n')}${tail}`);
      return file;
    },
    import(): ImportResult {
      const r = cli(['feature', 'import', '--json']);
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout) as ImportResult;
    },
    report(): FeatureReport {
      const r = cli(['feature', 'report', '--json']);
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout) as FeatureReport;
    },
  };
}

/** `feature/part` → rebuilt emplois per window (7, 30, 90 days), every one of them asserted to be an agent's. */
function rebuilt(report: FeatureReport): Record<string, [number, number, number]> {
  const out: Record<string, [number, number, number]> = {};
  for (const f of report.features) {
    for (const p of f.parts) {
      const w = [p.windows[7], p.windows[30], p.windows[90]];
      for (const x of w) assert.equal(x.bySource.agent.rebuilt, x.rebuilt, `${p.part}: a rebuilt emploi is not the agent's`);
      if (w[2].rebuilt) out[`${f.id}/${p.part}`] = [w[0].rebuilt, w[1].rebuilt, w[2].rebuilt];
    }
  }
  return out;
}
const counted = (report: FeatureReport): number =>
  report.features.flatMap((f) => f.parts).reduce((n, p) => n + p.windows[90].ok + p.windows[90].refused + p.windows[90].failed, 0);

test('1. a fixture transcript with known commands gives exactly those emplois, on their own days, source agent', () => {
  const s = scratch();
  s.write('.claude', 'a.jsonl', [
    line({ id: '1', ago: 3, command: 'orchestra bus check --run r1 && orchestra bus ack lot-1' }),
    line({ id: '2', ago: 20, command: 'cd /tmp && /home/me/.local/bin/orchestra check 2>&1 | tail -5' }), // old name
    line({ id: '3', ago: 60, command: 'FOO=1 timeout 30 orchestra spawn --task "x"; orchestra send --to w "hello"' }), // old names
    line({ id: '4', ago: 3, command: 'for t in 1 2; do orchestra fanout status "$t" progress; done' }),
    line({ id: '5', ago: 3, command: 'out=$(orchestra peers)\norchestra browser open http://x', tool: 'Bash' }),
    line({ id: '6', ago: 3, command: 'orchestra watch agent-event', tool: 'Monitor' }), // plumbing
    line({ id: '7', ago: 3, command: 'orchestra --help; orchestra spawn --help; orchestra help spawn; which orchestra' }), // no use of a feature
  ]);
  const result = s.import();
  const report = s.report();
  assert.deepEqual(rebuilt(report), {
    'bus/bus check': [1, 2, 2],
    'bus/bus ack': [1, 1, 1],
    'bus/bus send': [0, 0, 1],
    'agent-spawn/workspace spawn': [0, 0, 1],
    'boucle/fanout status': [1, 1, 1],
    'browser-panel/browser *': [1, 1, 1],
  });
  assert.equal(result.imported, 7);
  assert.equal(counted(report), 0, 'a rebuilt emploi has no outcome');
  assert.equal(report.features.find((f) => f.id === 'bus')?.lastUse, dayOf(daysAgo(3)));
  assert.ok(report.features.every((f) => f.windows[90].durations.count === 0));
});

test('2. the same tool call present in two transcripts (fork, account migration) is counted once', () => {
  const s = scratch();
  const call = line({ id: 'same', ago: 2, command: 'orchestra bus check' });
  s.write('.claude', 'original.jsonl', [call]);
  s.write('.claude', 'fork.jsonl', [call, line({ id: 'after-fork', ago: 2, command: 'orchestra bus check' })]);
  s.write('.claude-work', 'migrated.jsonl', [call]); // the Compte named by store.json
  fs.mkdirSync(path.join(s.root, '.claude-work', 'projects', 'alias'), { recursive: true });
  fs.symlinkSync(path.join(s.root, '.claude', 'projects', '-home-me-repo'), path.join(s.root, '.claude-work', 'projects', 'alias', 'linked'));
  assert.equal(s.import().imported, 2);
  assert.deepEqual(rebuilt(s.report()), { 'bus/bus check': [2, 2, 2] });
});

test('2b. a Compte of the store is read even when no other folder holds its calls', () => {
  const s = scratch();
  s.write('.claude-work', 'only.jsonl', [line({ id: 'w', ago: 2, command: 'orchestra bus check' })]);
  s.write('.claude-work', path.join('session', 'subagents', 'agent-1.jsonl'), [line({ id: 'sub', ago: 2, command: 'orchestra bus check' })]);
  assert.equal(s.import().imported, 2);
});

test('3. a command only quoted in a heredoc or a string is not counted', () => {
  const s = scratch();
  s.write('.claude', 'a.jsonl', [
    line({ id: '1', ago: 2, command: "cat > run.sh <<'EOF'\norchestra bus check\norchestra spawn\nEOF" }),
    line({ id: '2', ago: 2, command: 'cat <<-END >> notes.md\n\torchestra bus ack x\n\tEND' }),
    line({ id: '3', ago: 2, command: 'echo "then; orchestra bus check && orchestra peers" \'orchestra spawn\'' }),
    line({ id: '4', ago: 2, command: 'git commit -m "$(cat <<\'EOF\'\nfix: (orchestra bus check) was lost\norchestra peers\nEOF\n)"' }),
    line({ id: '5', ago: 2, command: "grep -rn 'orchestra bus send' . # orchestra bus check\nssh box 'orchestra peers'" }),
    // really run, around the quoted text: these two count
    line({ id: '6', ago: 2, command: 'orchestra bus send --to w "$(cat <<\'EOF\'\norchestra spawn )\nEOF\n)"; echo "$(orchestra whoami)"' }),
  ]);
  assert.equal(s.import().imported, 1);
  // `bus send` and `workspace whoami` ran (whoami is plumbing); nothing quoted was counted
  assert.deepEqual(rebuilt(s.report()), { 'bus/bus send': [1, 1, 1] });
});

test('4. running the import twice changes nothing', () => {
  const s = scratch();
  s.write('.claude', 'a.jsonl', [line({ id: '1', ago: 2, command: 'orchestra bus check; orchestra bus check' })]);
  assert.equal(s.import().imported, 2);
  const first = s.report();
  const second = s.import();
  assert.equal(second.imported, 0);
  assert.equal(second.already, 2);
  assert.deepEqual(s.report(), first);
  assert.deepEqual(rebuilt(first), { 'bus/bus check': [2, 2, 2] });
});

test('5. days already covered by real counting are not imported', () => {
  const s = scratch();
  openFeatureStore(s.home, { now: daysAgo(5) }).close(); // real counting started 5 days ago
  const real = s.cli(['bus', 'check'], { ORCHESTRA_WS_ID: 'ws-1', ORCHESTRA_RUN_ID: 'r1' }); // counted whatever it answers
  assert.notEqual(real.status, null);
  s.write('.claude', 'a.jsonl', [7, 5, 2, 0].map((ago) => line({ id: `d${ago}`, ago, command: 'orchestra bus check' })));
  const result = s.import();
  assert.equal(result.imported, 1);
  assert.equal(result.covered, 3);
  const report = s.report();
  assert.deepEqual(rebuilt(report), { 'bus/bus check': [0, 1, 1] });
  assert.equal(counted(report), 1, 'the really counted command is untouched');
  assert.equal(report.features.find((f) => f.id === 'bus')?.countedSince, dayOf(daysAgo(5)), 'an import never moves counted-since');
});

test('6. rebuilt figures are shown apart from counted ones in the text report and in --json', () => {
  const s = scratch();
  s.write('.claude', 'a.jsonl', [line({ id: '1', ago: 2, command: 'orchestra bus check' }), line({ id: '2', ago: 3, command: 'orchestra bus check' })]);
  s.cli(['bus', 'check'], { ORCHESTRA_WS_ID: 'ws-1', ORCHESTRA_RUN_ID: 'r1' });
  s.import();
  const week = s.report().features.find((f) => f.id === 'bus')!.windows[7];
  assert.equal(week.rebuilt, 2);
  assert.equal(week.ok + week.refused + week.failed, 1);
  assert.equal(week.bySource.agent.rebuilt, 2);
  const text = s.cli(['feature', 'report', '--feature', 'bus']).stdout;
  const sevenDays = text.split('\n').find((l) => l.trim().startsWith('7d:'))!;
  const [figures, apart] = sevenDays.split(' — ');
  const [, ok, refused, failed] = figures.match(/(\d+) ok, (\d+) refused, (\d+) failed/)!.map(Number);
  assert.equal(ok + refused + failed, 1, sevenDays);
  assert.match(apart, /\b2 rebuilt\b/, sevenDays);
});

test('4b. an import that cannot write imports nothing, and the next one imports everything', () => {
  const s = scratch();
  s.write('.claude', 'a.jsonl', [line({ id: '1', ago: 2, command: 'orchestra bus check' })]);
  const db = openFeatureStore(s.home);
  db.exec("CREATE TRIGGER full BEFORE INSERT ON daily BEGIN SELECT RAISE(ABORT, 'disk full'); END");
  const r = s.cli(['feature', 'import']);
  assert.equal(r.status, 1, r.stdout);
  assert.match(r.stderr, /nothing was imported/);
  db.exec('DROP TRIGGER full');
  db.close();
  assert.equal(s.import().imported, 1);
  assert.deepEqual(rebuilt(s.report()), { 'bus/bus check': [1, 1, 1] });
});

test('7. a torn or unreadable transcript is skipped and its count reported', () => {
  const s = scratch();
  const good = line({ id: 'good', ago: 2, command: 'orchestra bus check' });
  s.write('.claude', 'good.jsonl', [good]);
  const torn = line({ id: 'cut', ago: 2, command: 'orchestra bus ack x' });
  s.write('.claude', 'torn.jsonl', [line({ id: 'before-cut', ago: 2, command: 'orchestra bus send --to a b' }), torn.slice(0, torn.length / 2)], '');
  const locked = s.write('.claude', 'locked.jsonl', [line({ id: 'locked', ago: 2, command: 'orchestra spawn' })]);
  fs.chmodSync(locked, 0o000);
  const text = s.cli(['feature', 'import']);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^2 torn or unreadable transcripts skipped\.$/m);
  assert.match(text.stdout, /^1 emplois rebuilt from 1 transcripts/);
  assert.equal(s.import().skipped, 2);
  assert.deepEqual(rebuilt(s.report()), { 'bus/bus check': [1, 1, 1] });
});
