// #1178: scripts/check-rig-electron.mjs refuses the old stop orders, and the repo's rigs pass it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scan, repoFiles } from '../../scripts/check-rig-electron.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SUPERVISED = "import './lib/rig-supervise.mjs';\n";
const rig = (body: string, file = 'scripts/e2e-new.mjs') => scan([{ file, text: body }]);

test('the repo has no violation', () => {
  assert.deepEqual(scan(repoFiles(ROOT)), []);
});

test('a group signal other than SIGKILL is refused, in JS and in shell', () => {
  for (const line of [
    "process.kill(-app.pid, 'SIGTERM');",
    'process.kill(-h.p.pid, sig);',
    'process.kill(-pid);',
    "process.kill(-ctx.app.pid, 'SIGINT');",
  ]) assert.match(rig(SUPERVISED + line).join(), /group-signal/, line);
  for (const line of ['kill -- -"$APP_PID"', 'kill -TERM -- -$APP_PID', 'kill -s INT -$pgid', 'true; kill -$PID']) {
    assert.match(rig(line, 'scripts/e2e-new.sh').join(), /group-signal/, line);
  }
  for (const line of ["process.kill(-app.pid, 'SIGKILL');", 'process.kill(-app.pid, 0);', "process.kill(app.pid, 'SIGTERM');"]) assert.deepEqual(rig(SUPERVISED + line), [], line);
  for (const line of ['kill -9 -- -"$APP_PID"', 'kill -0 -$pid', 'kill -KILL -$pid', 'kill "$APP_PID"']) assert.deepEqual(rig(line, 'scripts/e2e-new.sh'), [], line);
});

test('a rig that stops its compositor itself is refused', () => {
  for (const line of ["sway.kill('SIGTERM');", "process.kill(-sway.swayPid, 'SIGKILL');", 'process.kill(swayPid);', 'ctx.sway?.kill();']) {
    assert.match(rig(SUPERVISED + line).join(), /compositor/, line);
  }
  assert.match(rig('. lib/rig-supervise.sh\nkill "$SWAY_PID"', 'scripts/e2e-new.sh').join(), /compositor/);
});

test('a rig that opens Electron or a compositor outside the supervisor is refused', () => {
  const spawnIt = "spawn(path.join(APP, 'node_modules/electron/dist/electron'), [APP]);";
  assert.match(rig(`import { spawn } from 'node:child_process';\n${spawnIt}`).join(), /unsupervised/);
  assert.match(rig("spawn(bin, ['--ozone-platform=wayland']);").join(), /unsupervised/);
  assert.match(rig("import { launchApp } from './pause-ui/lib.mjs';").join(), /unsupervised/);
  assert.match(rig("const sway = spawn('sway', ['-c', cfg]);").join(), /unsupervised/);
  assert.match(rig('sway -c "$CFG" &\nscripts/e2e-contained-rig.sh true', 'scripts/e2e-new.sh').join(), /unsupervised/);
  assert.deepEqual(rig(SUPERVISED + spawnIt), []);
  assert.deepEqual(rig('exec "$HERE/e2e-contained-rig.sh" node x.mjs', 'scripts/e2e-new.sh'), []);
  assert.deepEqual(rig(`// ${spawnIt}`), []);
});

test('#1180: a new Electron rig that skips the queue is refused', () => {
  const electron = "spawn(bin, ['--ozone-platform=wayland']);";
  assert.match(rig(electron).join(), /unsupervised/, 'outside the supervisor = outside the queue');
  assert.match(rig("spawnSync('bash', ['scripts/e2e-slack-bot.sh'], { timeout: 1000 });").join(), /unsupervised/);
  for (const line of ["spawn(bin, [], { env: { CI: 'true' } });", 'process.env.CI = "1";', "const env = { ORCHESTRA_RIG_TURN_DIR: tmp };"]) {
    assert.match(rig(SUPERVISED + line).join(), /queue-skip/, line);
  }
  assert.match(rig('CI=true bash scripts/e2e-contained-rig.sh true', 'scripts/e2e-new.sh').join(), /queue-skip/);
});
