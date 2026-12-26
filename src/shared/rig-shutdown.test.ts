// #1178: the shared rig shutdown. `scripts/lib/rig-run.py` (the supervisor) and `scripts/lib/rig-app.mjs` (closeApp), driven with
// fake processes — a copy of `sleep` named like the real binaries stands for them. The real-Electron proof is scripts/e2e-rig-shutdown.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RIG_RUN = path.join(ROOT, 'scripts/lib/rig-run.py');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A world of fake binaries: each one is a shell-less node script whose /proc exe + comm read like the real thing. */
function world(t: { after: (f: () => void) => void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sleepBin = fs.realpathSync(spawnSync('bash', ['-c', 'command -v sleep'], { encoding: 'utf8' }).stdout.trim());
  const py = fs.realpathSync(spawnSync('bash', ['-c', 'command -v python3'], { encoding: 'utf8' }).stdout.trim());
  for (const n of ['electron', 'sway', 'dbus-daemon']) fs.copyFileSync(py, path.join(dir, n));
  for (const n of ['electron', 'sway', 'dbus-daemon']) fs.chmodSync(path.join(dir, n), 0o755);
  // each fake logs what it receives, in one file, in order
  const fake = path.join(dir, 'fake.py');
  fs.writeFileSync(fake, [
    'import os, signal, sys, time',
    'log, name, mode = sys.argv[1], sys.argv[2], sys.argv[3]',
    'def w(s):',
    '    with open(log, "a") as f: f.write(name + " " + s + "\\n")',
    'def on(n, f):',
    '    w("term")',
    '    if mode != "stubborn": sys.exit(0)',
    'signal.signal(signal.SIGTERM, on)',
    'w("up %d" % os.getpid())',
    'while True: time.sleep(0.05)',
  ].join('\n'));
  const log = path.join(dir, 'events.log');
  const start = (name: string, bin: string, mode = 'clean', extra = '') => `"${path.join(dir, bin)}" "${fake}" "${log}" ${name} ${mode} ${extra} &`;
  const events = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : []);
  const pids = () => events().filter((l) => / up \d+$/.test(l)).map((l) => Number(l.split(' ').pop()));
  const alive = () => pids().filter((p) => { try { return fs.readFileSync(`/proc/${p}/stat`, 'utf8').split(') ')[1][0] !== 'Z'; } catch { return false; } });
  return { dir, log, sleepBin, start, events, pids, alive };
}

const env = (dir: string, extra: Record<string, string> = {}) => ({ ...process.env, CI: '', ORCHESTRA_RIG_TURN_DIR: path.join(dir, 'turn'), ORCHESTRA_RIG_TERM_MS: '600', ...extra });
/** The order every ending must keep: apps first, then the rest, the compositor and the bus last. */
function assertOrder(events: string[]) {
  const terms = events.filter((l) => l.endsWith(' term')).map((l) => l.split(' ')[0]);
  const at = (n: string) => terms.indexOf(n);
  assert.ok(at('app') >= 0, `the app got SIGTERM (${terms.join(',')})`);
  assert.ok(at('sway') > at('app'), `the compositor is stopped after the app (${terms.join(',')})`);
  assert.ok(at('bus') > at('app'), `the private bus is stopped after the app (${terms.join(',')})`);
}

const rigBody = (w: ReturnType<typeof world>, tail: string, appMode = 'clean') => [
  w.start('sway', 'sway'), w.start('bus', 'dbus-daemon'), w.start('app', 'electron', appMode), w.start('helper', 'electron', 'clean', '--type=gpu-process'),
  // a detached orphan: its parent exits at once, its own session (what a keeper or a no-agent command is)
  `( setsid "${w.dir}/electron" "${w.dir}/fake.py" "${w.log}" orphan clean & ) `,
  `for i in $(seq 100); do [ "$(grep -c ' up ' '${w.log}' 2>/dev/null)" = 5 ] && break; sleep 0.05; done`,
  tail,
].join('\n');

for (const [how, tail, code] of [['ends normally', 'exit 0', 0], ['fails', 'exit 3', 3]] as const) {
  test(`a rig that ${how} leaves no live process; apps close before the compositor; Chromium helpers get no SIGTERM`, (t) => {
    const w = world(t);
    const r = spawnSync('python3', [RIG_RUN, '--', 'bash', '-c', rigBody(w, tail)], { env: env(w.dir), encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, code, r.stderr);
    assert.deepEqual(w.alive(), [], r.stderr);
    assertOrder(w.events());
    assert.ok(!w.events().includes('helper term'), 'a --type= process is never sent SIGTERM');
    assert.ok(w.events().includes('orphan term'), 'the detached orphan is closed too');
  });
}

for (const [how, signal, target] of [['times out (SIGTERM to the group)', 'SIGTERM', 'group'], ['is interrupted (SIGINT to the group)', 'SIGINT', 'group'], ['is killed (SIGKILL of its process)', 'SIGKILL', 'pid'], ['has its whole group SIGKILLed', 'SIGKILL', 'group']] as const) {
  test(`a rig that ${how} leaves no live process, in the clean order`, async (t) => {
    const w = world(t);
    const child = spawn('python3', [RIG_RUN, '--', 'bash', '-c', rigBody(w, 'sleep 60')], { env: env(w.dir), stdio: 'ignore', detached: true });
    for (let i = 0; i < 200 && w.pids().length < 5; i++) await sleep(50);
    assert.equal(w.pids().length, 5);
    await sleep(200);
    process.kill(target === 'group' ? -child.pid! : child.pid!, signal);
    for (let i = 0; i < 200 && w.alive().length; i++) await sleep(50);
    assert.deepEqual(w.alive(), []);
    assertOrder(w.events());
  });
}

test('an app that ignores SIGTERM is killed after a bounded wait, and the rig says so', (t) => {
  const w = world(t);
  const t0 = Date.now();
  const r = spawnSync('python3', [RIG_RUN, '--', 'bash', '-c', rigBody(w, 'exit 0', 'stubborn')], { env: env(w.dir), encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /ignored SIGTERM for 0\.6 ?s — SIGKILL/);
  assert.deepEqual(w.alive(), []);
  assert.ok(Date.now() - t0 < 15000);
});

test('closeApp: SIGTERM to the main process only, waits, then SIGKILLs what is left of its group; says so when ignored', async (t) => {
  const w = world(t);
  const { closeApp } = await import('../../scripts/lib/rig-app.mjs');
  for (const mode of ['clean', 'stubborn']) {
    fs.rmSync(w.log, { force: true });
    // the main process leads its group; a Chromium-like helper shares it
    const app = spawn('bash', ['-c', `${w.start(`${mode}-helper`, 'electron', 'clean', '--type=zygote')}\nexec "${w.dir}/electron" "${w.dir}/fake.py" "${w.log}" app ${mode}`], { detached: true, stdio: 'ignore' });
    for (let i = 0; i < 200 && w.pids().length < 2; i++) await sleep(50);
    const said: string[] = [];
    const r = await closeApp(app, { graceMs: 600, log: (s: string) => said.push(s) });
    for (let i = 0; i < 100 && w.alive().length; i++) await sleep(20);
    assert.deepEqual(w.alive(), []);
    assert.equal(r.ignored, mode === 'stubborn');
    assert.equal(/ignored SIGTERM/.test(said.join('\n')), mode === 'stubborn');
    assert.ok(!w.events().includes(`${mode}-helper term`), 'the helper is SIGKILLed, never SIGTERMed');
  }
});
