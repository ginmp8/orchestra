// #1164 — runs INSIDE the contained rig (measure-offscreen-drive.sh): one fresh Electron per mechanism arm, at most one at a time.
// Usage: measure-offscreen-drive.sh <repo-dir> [--arms a,b] [--electron <dist/electron>] [--export <file.jsonl>] [--scenarios displayed,away,dpms,lock]
import './lib/rig-supervise.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateRuntimeDir, handedEnvProblems } from './lib/rig-runtime.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const REPO = path.resolve(argv[0] || '.');
const flag = (n, d) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : d;
};
const refuse = (m) => {
  console.error(`ABORT: ${m}`);
  process.exit(2);
};
const { RIG_DIR, RIG_WAYLAND } = process.env;
if (!RIG_DIR || !RIG_WAYLAND) refuse('run via scripts/measure-offscreen-drive.sh (the contained rig)');
if (process.env.DISPLAY) refuse('DISPLAY set — X11 would reach the human');
if (process.env.WAYLAND_DISPLAY !== RIG_WAYLAND || RIG_WAYLAND === 'wayland-1') refuse(`WAYLAND_DISPLAY is not the rig's own`);
const ELECTRON = flag('--electron', path.join(REPO, 'node_modules/electron/dist/electron'));
if (!fs.existsSync(ELECTRON)) refuse(`${ELECTRON} missing`);
const XDG = privateRuntimeDir();
const BUS = process.env.DBUS_SESSION_BUS_ADDRESS ?? '';
if (!BUS.startsWith(`unix:path=${RIG_DIR}/`)) refuse('DBUS_SESSION_BUS_ADDRESS is not the rig nonexistent bus');
const OUT = flag('--out', path.join(RIG_DIR, 'osd'));
fs.mkdirSync(OUT, { recursive: true });

const SWITCHES = 'disable-renderer-backgrounding;disable-background-timer-throttling;disable-backgrounding-occluded-windows';
const ARMS = flag(
  '--arms',
  'view-hidden,view-hidden-bt0,view-hidden-switches,view-detached,hidden-window,osr-window,osr-view,osr-view-attached,osr-host',
).split(',');

async function runOne(arm) {
  const dir = path.join(OUT, arm);
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const env = {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    HOME: home,
    XDG_RUNTIME_DIR: XDG,
    DBUS_SESSION_BUS_ADDRESS: BUS,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    WAYLAND_DISPLAY: RIG_WAYLAND,
    SWAYSOCK: process.env.SWAYSOCK,
    XDG_SESSION_TYPE: 'wayland', // Electron 45 ignores the hint below, 33 (still measured) reads it
    ELECTRON_OZONE_PLATFORM_HINT: 'wayland',
    OSD_ARM: arm,
    OSD_OUT: dir,
    OSD_SCENARIOS: flag('--scenarios', 'displayed,away,dpms,lock'),
    OSD_SWITCHES: flag('--switches', arm.endsWith('-switches') ? SWITCHES : ''),
  };
  const handed = handedEnvProblems(env, { home, wayland: RIG_WAYLAND, xdg: XDG, noBusPath: BUS.replace(/^unix:path=/, '') });
  if (handed.length) refuse(`child env violates the rig runtime contract: ${handed.join('; ')}`);
  const child = spawn(ELECTRON, [path.join(HERE, 'measure-offscreen-drive-main.cjs'), '--ozone-platform=wayland', '--no-sandbox'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const timer = setTimeout(() => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  }, 240_000);
  const exit = await new Promise((r) => child.on('exit', (code, sig) => r({ code, sig })));
  clearTimeout(timer);
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    /* gone */
  }
  fs.writeFileSync(path.join(dir, 'out.txt'), out);
  fs.rmSync(home, { recursive: true, force: true });
  const line = out.split('\n').find((l) => l.startsWith('OSD_RESULT '));
  if (!line) return { arm, error: `no result; exit=${exit.code} sig=${exit.sig}: ${out.split('\n').filter((l) => !/bus\.cc/.test(l)).join('\n').slice(-700)}` };
  return JSON.parse(line.slice('OSD_RESULT '.length));
}

const rows = [];
for (const arm of ARMS) {
  const r = await runOne(arm);
  rows.push(r);
  console.log(JSON.stringify(r));
}
const out = flag('--export', null);
if (out) fs.writeFileSync(path.resolve(out), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
