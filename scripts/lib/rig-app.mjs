// #1178: stop a rig's app WITHOUT crashing it, in the middle of a rig (a restart arm, a teardown). Whatever this leaves behind is
// closed by the rig's supervisor (rig-run.py), the compositor last.
//   closeApp(app)                       SIGTERM to the main process only → wait → SIGKILL what is left of its group
//   node scripts/lib/rig-app.mjs close <pid>...   the same from a shell rig
// A rig that tests a hard kill keeps its own SIGKILL: it writes no core.
import fs from 'node:fs';
import { procStat, isAlive } from './rig-procs.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const signalPid = (pid, sig) => { try { process.kill(pid, sig); } catch { /* gone */ } };
const groupOf = (pid) => { try { return Number(fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop().split(' ')[2]); } catch { return 0; } };

/**
 * `app` is the ChildProcess the rig spawned (or its pid). Resolves `{ ignored }`: true = it was still alive after `graceMs` and was
 * SIGKILLed, which is also logged. The group is only killed when the app leads it (spawned `detached`), so a rig never kills itself.
 */
export async function closeApp(app, { graceMs = Number(process.env.ORCHESTRA_RIG_TERM_MS) || 10_000, label = 'app', log = console.log } = {}) {
  const pid = typeof app === 'number' ? app : app?.pid;
  if (!pid) return { ignored: false };
  const at = procStat(pid);
  const leads = !!at && groupOf(pid) === pid;
  let ignored = false;
  if (at && at.state !== 'Z') {
    signalPid(pid, 'SIGTERM');
    const until = Date.now() + graceMs;
    while (isAlive(pid, at.start) && Date.now() < until) await sleep(50);
    if (isAlive(pid, at.start)) {
      ignored = true;
      log(`[rig-app] ${label} pid ${pid} ignored SIGTERM for ${graceMs / 1000} s — SIGKILL`);
      signalPid(pid, 'SIGKILL');
      while (isAlive(pid, at.start)) await sleep(20);
    }
  }
  if (leads || !at) signalPid(-pid, 'SIGKILL'); // already gone: its group id is its pid, if it led one
  return { ignored };
}

if (process.argv[1]?.endsWith('rig-app.mjs') && process.argv[2] === 'close') {
  for (const p of process.argv.slice(3).map(Number).filter(Boolean)) await closeApp(p);
}
