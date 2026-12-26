// #1178: first import of every node rig that opens Electron. Re-runs the rig under the supervisor (rig-run.py), which closes what
// it started in the safe order however it ends. Nothing for the caller to add to its command.
// A driver already inside a supervisor (the contained rig, or a rig that runs another) is left as it is: it keeps its own parent.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function supervised() {
  // the keyring rigs' preflight exits before it opens anything (unit tests run it): no turn to wait for
  if (process.argv.includes('--preflight-only') && /^e2e-(keyring|cookie-fuse)\.mjs$/.test(path.basename(process.argv[1] ?? ''))) return true;
  const { RIG_DIR, XDG_RUNTIME_DIR } = process.env;
  if (RIG_DIR && XDG_RUNTIME_DIR === `${RIG_DIR}/xdg`) return true; // inside e2e-contained-rig.sh, which supervises itself
  try {
    for (let pid = process.ppid; pid > 1; pid = Number(fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop().split(' ')[1])) {
      const argv = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0'); // the script python RUNS, not a line that only names it
      if (path.basename(argv[0]).startsWith('python') && argv.slice(1, 4).some((a) => path.basename(a) === 'rig-run.py')) return true;
    }
  } catch { /* an ancestor exited under our feet: supervise */ }
  return false;
}

if (process.platform === 'linux' && !supervised()) {
  const run = fileURLToPath(new URL('./rig-run.py', import.meta.url));
  const r = spawnSync('python3', ['-I', run, '--watch-parent', '--', process.execPath, ...process.execArgv, ...process.argv.slice(1)], { stdio: 'inherit' });
  if (r.error) throw r.error;
  process.exit(r.status ?? 128 + (os.constants.signals[r.signal] ?? 0));
}
