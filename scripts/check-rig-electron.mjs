#!/usr/bin/env node
// #1178: every rig that opens Electron stops it through the shared shutdown (scripts/lib/rig-run.py + rig-app.mjs). Refused:
//   unsupervised   — a script that opens Electron and is not under the supervisor
//   group-signal   — anything but SIGKILL sent to a process GROUP (Electron: "GPU process isn't usable", a core dump)
//   compositor     — a rig stopping its own compositor: the supervisor does it, after the app ("Failed to shutdown")
// The supervisor also holds the computer's one rig turn (#1180), so a rig outside it skips the queue. Refused too:
//   unsupervised   — a JS harness that launches a shell rig: its own time limits would count the wait
//   queue-skip     — a rig setting CI or the turn's lock dir: only the CI workflow runs without the queue
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** What names an Electron binary, a built app, or a launch of one. */
const OPENS_ELECTRON = /electron\/dist|'electron',\s*'dist'|require\(['"]electron['"]\)|\.bin\/electron|--ozone-platform|\.appBin\b|\bAPPIMAGE\b|\bAPP_BIN\b|\bE2E_ELECTRON\b|\bELECTRON_BIN\b|\belectronBin\b|\bCLI_EXE\b|e2e-contained-rig\.sh/;

/** Names Electron without opening it: the reason is the entry. A new script goes under the supervisor, not here. */
export const NOT_A_RIG = {
  'scripts/after-pack-check.cjs': 'packaging hook: runs the built binary as node (ELECTRON_RUN_AS_NODE), no window',
  'scripts/build-bus-abi.mjs': 'build step: reads the Electron ABI',
  'scripts/release.sh': 'release: names the built AppImage, never runs it',
  'scripts/electron-behaviour/main.cjs': 'the app a rig launches (runs inside Electron)',
  'scripts/e2e-browser-tabs-probe.cjs': 'the app a rig launches (runs inside Electron)',
  'scripts/measure-hidden-views-main.cjs': 'the app a rig launches (runs inside Electron)',
  'scripts/measure-offscreen-drive-main.cjs': 'the app a rig launches (runs inside Electron)',
  'scripts/probe-hidden-drive-main.cjs': 'the app a rig launches (runs inside Electron)',
  'scripts/spike-hidden-view-main.cjs': 'the app a rig launches (runs inside Electron)',
  'scripts/lib/rig-runtime.mjs': 'helper: refuses to run outside the contained rig, launches nothing',
  'scripts/lib/rig-supervise.mjs': 'the shim that supervises the others',
  'scripts/check-rig-electron.mjs': 'this check',
  'scripts/e2e-pinned-node.mjs': 'only deletes the APPIMAGE variable, opens nothing',
  'scripts/verify-fork-control.mjs': 'only names the contained rig in its printed instructions',
  'scripts/e2e-contained-rig-mutants.mjs': 'runs the contained rig, which supervises itself',
};
/** Imported by rigs, never run: the supervisor goes in the rig that imports a launch function from them. */
export const LAUNCHER_LIBS = ['scripts/pause-canary/lib.mjs', 'scripts/pause-ui/lib.mjs', 'scripts/lib/bloc-rig.mjs', 'scripts/chrome-sync-rig/world.ts'];
const IMPORTS_A_LAUNCH = /import\s*\{[^}]*\b(launchApp|launch|World)\b[^}]*\}\s*from\s*['"][^'"]*(pause-ui\/lib|pause-canary\/lib|\.\/lib|bloc-rig|world)\.(mjs|ts)['"]/;
/** Group signals that reach no Electron process. */
const GROUP_OK = {
  'scripts/ci/run-job.mjs': 'CI runner timeout: the rig tree under rig-run.py is in its own session, out of this group',
  'scripts/e2e-rig-shutdown.mjs': 'demonstrates the old orders on a minimal app, on purpose',
};

const strip = (text, file) => text.split('\n').map((l) => (/\.(sh|py)$/.test(file) ? (/^\s*#/.test(l) ? '' : l) : /^\s*(\/\/|\/\*|\*)/.test(l) ? '' : l));

/** A rig with a compositor of its own: a crash at teardown is the same, whether or not it names Electron. */
const OWN_SWAY = /\bsway\b[^\n'"]*\s-c\s|['"]sway['"]\s*,\s*\[/;

/** A shell rig is also covered by handing itself to the contained rig — unless it starts a compositor of its own. */
const supervised = (text, file) => (/\.sh$/.test(file)
  ? /lib\/rig-supervise\.sh|lib\/rig-run\.py/.test(text) || (/e2e-contained-rig\.sh/.test(text) && !OWN_SWAY.test(text))
  : /^import\s+['"](\.\.?\/)+(lib\/)?rig-supervise\.mjs['"];/m.test(text));

const GROUP_JS = /process\.kill\(\s*-\s*[\w$.?[\]]+\s*(\)|,(?!\s*(?:['"]SIGKILL['"]|0\b))[^)]*\))|os\.killpg\([^)]*SIG(?!KILL)/;
const GROUP_SH = /(^|[;&|({]\s*|\s)kill\s+(?:(?:-(?!9\b|KILL\b|0\b)\w+|-s\s+(?!KILL|9)\w+)\s+)?(?:--\s+)?"?-"?\$\{?\w/;
const COMPOSITOR = /\bsway\w*(?:\??\.pid)?\??\.kill\(|process\.kill\(\s*-?\s*(?:sway[\w.?]*|swayPid)\b|\bkill\s[^\n|;]*\$\{?SWAY_?PID/i;

const LAUNCHES_A_RIG = /(?:spawn|spawnSync|execFile|execFileSync|sh)\([^\n]*(?:e2e-[\w-]+\.sh|e2e-contained-rig)/;
const QUEUE_SKIP = /\bCI\s*[:=]\s*['"]?(?:true|1)\b|\bORCHESTRA_RIG_TURN_DIR\b/;
/** A mutant runner is CI's alone (mutant-guard refuses it in an agent session), and CI does not queue. */
const MUTANT_RUNNER = /(mutants?|mutate)[\w.-]*\.(mjs|sh)$|\/(mutants?|mutate)[\w.-]*\.mjs$/;

/** `files` = [{ file, text }] (repo-relative names). Returns one line per violation. */
export function scan(files) {
  const bad = [];
  for (const { file, text } of files) {
    const lines = strip(text, file);
    const code = lines.join('\n');
    const opens = OPENS_ELECTRON.test(code) || OWN_SWAY.test(code) || IMPORTS_A_LAUNCH.test(code) || (LAUNCHES_A_RIG.test(code) && !MUTANT_RUNNER.test(file));
    if (opens && !(file in NOT_A_RIG) && !LAUNCHER_LIBS.includes(file) && !supervised(code, file)) {
      bad.push(`${file}: unsupervised — opens Electron or a compositor; add ${file.endsWith('.sh') ? '. "$(dirname "${BASH_SOURCE[0]}")/lib/rig-supervise.sh"' : "import './lib/rig-supervise.mjs'; as its first import"}`);
    }
    lines.forEach((l, i) => {
      const group = /\.sh$/.test(file) ? GROUP_SH.test(l) : GROUP_JS.test(l);
      if (group && !(file in GROUP_OK)) bad.push(`${file}:${i + 1}: group-signal — use closeApp() (lib/rig-app.mjs); only SIGKILL may go to a group`);
      if (QUEUE_SKIP.test(l) && !file.startsWith('scripts/ci/') && file !== 'scripts/check-rig-electron.mjs' && !MUTANT_RUNNER.test(file)) bad.push(`${file}:${i + 1}: queue-skip — local rigs run one at a time (#1180)`);
      if (COMPOSITOR.test(l) && !(file in GROUP_OK && file.startsWith('scripts/e2e-rig-'))) bad.push(`${file}:${i + 1}: compositor — leave sway to the supervisor, which stops it after the app`);
    });
  }
  return bad;
}

export function repoFiles(root) {
  return execFileSync('git', ['-C', root, 'ls-files', '--cached', '--others', '--exclude-standard', 'scripts'], { encoding: 'utf8' })
    .split('\n')
    .filter((f) => /\.(mjs|cjs|js|ts|sh)$/.test(f) && fs.existsSync(path.join(root, f)))
    .map((file) => ({ file, text: fs.readFileSync(path.join(root, file), 'utf8') }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const bad = scan(repoFiles(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')));
  if (bad.length) { console.error(bad.join('\n')); console.error(`check-rig-electron: ${bad.length} violation(s)`); process.exit(1); }
  console.log('check-rig-electron: OK');
}
