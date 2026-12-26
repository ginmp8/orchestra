// #1180: local rigs that open the app run one at a time on a computer. The turn is held by the supervisor (scripts/lib/rig-run.py);
// these tests use their own lock dir, so they never queue behind a real rig.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planToolTrees } from './pause-procs.ts';
import { realKillDeps } from '../main/pause-kill.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RIG_RUN = path.join(ROOT, 'scripts/lib/rig-run.py');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function world(t: { after: (f: () => void) => void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-turn-'));
  const log = path.join(dir, 'events.log');
  const kids: Array<ReturnType<typeof spawn>> = [];
  t.after(() => {
    for (const k of kids) try { k.kill('SIGKILL'); } catch { /* gone */ }
    spawnSync('sleep', ['0.5']);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const env = (extra: Record<string, string> = {}) => ({ ...process.env, CI: '', ORCHESTRA_RIG_TURN_DIR: path.join(dir, 'turn'), ORCHESTRA_RIG_TURN_REPORT_MS: '300', ...extra });
  /** A rig that writes `<name> start` / `<name> end`, running for `secs`. */
  const rig = (name: string, secs: number, extra: Record<string, string> = {}) => {
    const out = path.join(dir, `${name}.err`);
    const p = spawn('python3', [RIG_RUN, '--', 'bash', '-c', `echo "${name} start" >> '${log}'; sleep ${secs}; echo "${name} end" >> '${log}'`], { env: env(extra), stdio: ['ignore', 'ignore', fs.openSync(out, 'w')] });
    kids.push(p);
    const done = new Promise<number | null>((r) => p.once('exit', (c) => r(c)));
    return { p, done, err: () => fs.readFileSync(out, 'utf8') };
  };
  const events = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  const until = async (f: () => boolean, ms = 8000) => { for (let i = 0; i < ms / 50 && !f(); i++) await sleep(50); assert.ok(f(), `timed out; events: ${events().join(', ')}`); };
  return { dir, log, env, rig, events, until };
}

test('two rigs run one after the other; the waiting one says who holds the turn and for how long', async (t) => {
  const w = world(t);
  const a = w.rig('a', 1.5, { ORCHESTRA_WS_ID: 'aaaaaaaa-1111' });
  await w.until(() => w.events().includes('a start'));
  const b = w.rig('b', 0, { ORCHESTRA_WS_ID: 'bbbbbbbb-2222' });
  assert.equal(await b.done, 0, b.err());
  await a.done;
  assert.deepEqual(w.events(), ['a start', 'a end', 'b start', 'b end']);
  assert.match(b.err(), /\[rig-turn\] waiting: the turn is held by .+ \(workspace aaaaaaaa\) for \d+s/);
  assert.match(b.err(), /\[rig-turn\] got the turn after \d+s/);
  assert.doesNotMatch(a.err(), /rig-turn/, 'the first one waited for nothing');
});

for (const [how, kill] of [['is SIGKILLed', (p: ReturnType<typeof spawn>) => p.kill('SIGKILL')], ['is interrupted', (p: ReturnType<typeof spawn>) => p.kill('SIGINT')]] as const) {
  test(`a holder that ${how} gives the turn back at once`, async (t) => {
    const w = world(t);
    const a = w.rig('a', 60);
    await w.until(() => w.events().includes('a start'));
    const b = w.rig('b', 0);
    await w.until(() => /waiting/.test(b.err()));
    const t0 = Date.now();
    kill(a.p);
    assert.equal(await b.done, 0, b.err());
    assert.ok(Date.now() - t0 < 8000, `${Date.now() - t0} ms`);
    assert.ok(w.events().includes('b start') && !w.events().includes('a end'));
  });
}

test('a rig whose workspace is deleted gives the turn back', async (t) => {
  const w = world(t);
  const repo = path.join(w.dir, 'gone-repo');
  fs.mkdirSync(path.join(repo, 'scripts', 'lib'), { recursive: true });
  fs.copyFileSync(RIG_RUN, path.join(repo, 'scripts', 'lib', 'rig-run.py'));
  const a = spawn('python3', [path.join(repo, 'scripts', 'lib', 'rig-run.py'), '--', 'bash', '-c', `echo "a start" >> '${w.log}'; sleep 60`], { env: w.env(), stdio: 'ignore' });
  t.after(() => a.kill('SIGKILL'));
  await w.until(() => w.events().includes('a start'));
  const b = w.rig('b', 0);
  await w.until(() => /waiting/.test(b.err()));
  fs.rmSync(repo, { recursive: true, force: true });
  assert.equal(await b.done, 0, b.err());
  assert.ok(w.events().includes('b start'));
});

test('a rig that starts another rig does not block itself, even through `env -i`', (t) => {
  const w = world(t);
  const inner = `python3 "${RIG_RUN}" -- bash -c 'echo inner >> "${w.log}"'`;
  const r = spawnSync('python3', [RIG_RUN, '--', 'bash', '-c', `env -i PATH=/usr/bin:/bin ${inner}; echo outer >> '${w.log}'`], { env: w.env(), encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(w.events(), ['inner', 'outer']);
  assert.doesNotMatch(r.stderr, /waiting/);
});

test('a command line that only NAMES rig-run.py does not count as a holding rig', async (t) => {
  const w = world(t);
  w.rig('a', 1.5);
  await w.until(() => w.events().includes('a start'));
  const r = spawnSync('bash', ['-c', `: rig-run.py; python3 "${RIG_RUN}" -- bash -c 'echo b >> "${w.log}"'; :`], { env: w.env(), encoding: 'utf8', timeout: 20000 });
  assert.match(r.stderr, /waiting/);
  assert.deepEqual(w.events(), ['a start', 'a end', 'b']);
});

test('CI does not queue', async (t) => {
  const w = world(t);
  const a = w.rig('a', 1.5);
  await w.until(() => w.events().includes('a start'));
  const b = w.rig('b', 0, { CI: 'true' });
  assert.equal(await b.done, 0, b.err());
  assert.ok(!w.events().includes('a end'), 'b ran while a held the turn');
  await a.done;
});

test('waiting does not count against the rig’s own limit: the rig starts, and its timer with it, only once it has the turn', async (t) => {
  const w = world(t);
  w.rig('a', 2);
  await w.until(() => w.events().includes('a start'));
  // the rig gives itself 1 s; it waits about 2 s for the turn first
  const r = spawnSync('python3', [RIG_RUN, '--', 'timeout', '1', 'bash', '-c', 'sleep 0.3'], { env: w.env(), encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /got the turn after [1-9]\d*s/);
});

test('the Boucle reads the waiting agent as working: the waiting rig is in the tool tree of its CLI', async (t) => {
  const w = world(t);
  w.rig('a', 30);
  await w.until(() => w.events().includes('a start'));
  // a stand-in CLI whose Bash tool shell runs a rig that has to wait, the shape the host reads (workingByNow → planToolTrees)
  const cli = spawn(process.execPath, ['-e', `require('child_process').spawn('bash', ['-c', ${JSON.stringify(`python3 "${RIG_RUN}" -- true; :`)}], { stdio: 'ignore' }); setTimeout(() => {}, 30000)`], { env: w.env(), stdio: 'ignore' });
  t.after(() => cli.kill('SIGKILL'));
  const deps = realKillDeps();
  const members = () => {
    const table = deps.readTable();
    const me = table.find((p) => p.pid === cli.pid);
    return me ? planToolTrees(table, me).members : [];
  };
  await w.until(() => members().some((m) => m.cmd.includes('rig-run.py')));
  assert.equal(w.events().filter((e) => e !== 'a start').length, 0, 'it is still waiting');
});
