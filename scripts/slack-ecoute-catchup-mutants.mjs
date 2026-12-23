#!/usr/bin/env node
// Écoute Slack catch-up (#1077) — mutants of each guard: the unmutated tree is GREEN (control), every mutant must turn the seam test RED.
//   node scripts/slack-ecoute-catchup-mutants.mjs [--only <id>] [--check-anchors] [--list]
// Each mutant edits ONE source file in place and restores it from memory afterwards (also on a signal).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const TEST = 'src/slack-bot/slack-ecoute-catchup.test.ts';

/** id, file, [from, to], what turns red, optional second [file, [from, to]]. */
const MUTANTS = [
  ['missed-not-read-again', 'src/main/slack-routes.ts', ["if (state === 'connected' && deps.settings().enabled) catchup?.connected(); // #1077", ''], 'a reconnection reads nothing again'],
  ['missed-oldest-ignored', 'src/shared/slack-ecoute-catchup.ts', ['return e.lastDeliveredTs ?? (e.openedAt / 1000).toFixed(6);', 'return (Date.now() / 1000 + 3600).toFixed(6);'], 'the re-read starts after the missed messages'],
  ['missed-one-page', 'src/slack-bot/history.ts', ['if (!cursor) break;', 'break;'], 'only the first page of a long gap is read'],
  ['missed-replies-of-last-delivered', 'src/slack-bot/history.ts', ['latest: oldest, inclusive: true', 'latest: oldest'], 'a reply under the last delivered message of a channel is never read'],
  ['missed-threads-of-channel', 'src/slack-bot/history.ts', ['if (compareSlackTs(m.latest_reply, oldest) > 0) all.push', 'if (false) all.push'], 'a whole-channel place misses the threads answered during the gap'],
  // The Pause is checked twice (the catch-up reads nothing, the turn refuses): the arm removes BOTH.
  ['paused-woken', 'src/main/slack-ecoute-turn.ts', ['deps.paused(ecoute.workspaceId) || ', ''], 'a paused agent is woken', ['src/main/slack-ecoute-catchup.ts', ['if (d.blocked?.(e.workspaceId)) return later(id, lane, blockedMs);', '']]],
  ['admission-skipped', 'src/main/slack-ecoute-turn.ts', ['|| (await deps.held(ecoute.workspaceId))', ''], 'the Admission gate is skipped'],
  ['delivered-before-accept', 'src/main/slack-ecoute-turn.ts', ["if (!(await deps.start(", "recordSlackEcouteDelivered(ecouteId, messages[messages.length - 1].ts);\n  if (!(await deps.start("], 'recorded before the host accepted the turn'],
  ['held-dropped', 'src/main/slack-ecoute-catchup.ts', ["if (outcome !== 'delivered') return later(id, lane, backoff(lane, outcome === 'failed' ? maxRetryMs * 10 : maxRetryMs));", "if (outcome !== 'delivered') return void lane.owed.clear();"], 'a held / refused turn is never retried'],
  ['live-overtakes-read', 'src/main/slack-ecoute-catchup.ts', ['if (lane.stale) {', 'if (lane.stale && !lane.owed.size) {'], 'a live message is delivered ahead of the older ones being read'],
  ['not-patient', 'src/slack-bot/history.ts', ['{ patient: true }', '{}'], 'a re-read gives up on a rate limit like an ordinary call'],
  ['read-only-once-per-gap', 'src/main/slack-ecoute-catchup.ts', ['lane.stale = true; // synchronously', 'lane.stale = !lane.failures && !lane.owed.size && !d.list()[0].lastDeliveredTs; // synchronously'], 'only the first connection reads'],
];

const editsOf = ([, file, edit, , second]) => [[file, edit], ...(second ? [second] : [])];
const args = process.argv.slice(2);
if (args.includes('--list')) {
  for (const [id, , , what] of MUTANTS) console.log(`${id}: ${what}`);
  process.exit(0);
}
if (args.includes('--check-anchors')) {
  const stale = MUTANTS.filter((m) => editsOf(m).some(([file, [from]]) => !fs.readFileSync(path.join(root, file), 'utf8').includes(from)));
  for (const [id] of stale) console.log(`STALE anchor: ${id}`);
  process.exit(stale.length ? 1 : 0);
}

// Async (never spawnSync): a SIGTERM must reach the restore handler while a test runs.
const run = () =>
  new Promise((resolve) => {
    const c = spawn(process.execPath, ['--test', '--test-skip-pattern=^9 ', '--experimental-strip-types', '--disable-warning=ExperimentalWarning', TEST], { cwd: root, timeout: 200_000, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    c.stdout.on('data', (d) => (stdout += d));
    c.on('close', (status) => resolve({ status, stdout }));
  });

let restore = () => {};
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { restore(); process.exit(130); });

const control = await run();
if (control.status !== 0) {
  console.error('CONTROL RED — fix the tests first:\n' + control.stdout.split('\n').filter((l) => /^not ok|# fail/.test(l)).join('\n'));
  process.exit(2);
}
console.log('control: GREEN');

const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
let escaped = 0;
for (const m of MUTANTS) {
  const [id, , , what] = m;
  if (only && id !== only) continue;
  const edits = editsOf(m).map(([file, [from, to]]) => ({ full: path.join(root, file), from, to }));
  const originals = edits.map((e) => fs.readFileSync(e.full, 'utf8'));
  if (edits.some((e, i) => !originals[i].includes(e.from))) {
    console.log(`${id}: STALE anchor`);
    escaped++;
    continue;
  }
  restore = () => edits.forEach((e, i) => fs.writeFileSync(e.full, originals[i]));
  edits.forEach((e, i) => fs.writeFileSync(e.full, originals[i].replace(e.from, e.to)));
  let r;
  try {
    r = await run();
  } finally {
    restore();
  }
  const red = r.status !== 0;
  if (!red) escaped++;
  console.log(`${id}: ${red ? 'RED (killed)' : 'GREEN — ESCAPED'} — ${what}`);
}
console.log(escaped ? `${escaped} mutant(s) escaped` : 'all mutants killed');
process.exit(escaped ? 1 : 0);
