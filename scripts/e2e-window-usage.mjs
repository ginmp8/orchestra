// #1046 — what the window counts, read back from `orchestra feature report --json`. The BUILT app (a client) + its daemon in a contained sway, real clicks, the real `claude` CLI
// against the local fake Anthropic API (zero tokens), a fake parakeet binary and Chromium's fake microphone. One clause per acceptance criterion (C1…C6).
// Run: pnpm run test:window-usage   (--idle-ms <n> shortens C2's 10 minutes while developing; the criterion run is the default).
import './lib/rig-supervise.mjs';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { contain, launch, sleep, waitFor } from './lib/bloc-rig.mjs';
import { startFakeApi } from './session-budget/fake-anthropic-api.mjs';

const argv = process.argv.slice(2);
const appDir = argv[0];
const ctx = contain(argv);
const IDLE_MS = Number(ctx.flag('--idle-ms', 10 * 60_000));
const out = ctx.flag('--out', path.join(ctx.RIG_DIR, 'shots'));
fs.mkdirSync(out, { recursive: true });

// The STT engine is an external binary: a stand-in that says one sentence (nothing while `silent` exists) and logs how much audio it was handed.
const voiceDir = path.join(ctx.RIG_DIR, 'voice');
const sttLog = path.join(voiceDir, 'stt.log');
const silent = path.join(voiceDir, 'silent');
fs.mkdirSync(path.join(voiceDir, 'whisper.cpp/build/bin'), { recursive: true });
fs.mkdirSync(path.join(voiceDir, 'models'), { recursive: true });
fs.writeFileSync(path.join(voiceDir, 'models/ggml-parakeet-tdt-0.6b-v3-f16.bin'), '');
fs.writeFileSync(path.join(voiceDir, 'whisper.cpp/build/bin/parakeet-cli'), `#!/bin/sh\nfor f; do :; done\nstat -c %s "$f" >> '${sttLog}'\n[ -e '${silent}' ] || echo "bonjour le monde"\n`, { mode: 0o755 });

// The turn whose newest rig prompt says RIGHOLD stays running, so the next prompt waits in the queue tray.
const api = await startFakeApi({ keepMessages: true, reply: (r) => {
  const s = JSON.stringify(r.messages ?? []);
  return r.tools > 0 && s.lastIndexOf('RIGHOLD') > Math.max(s.lastIndexOf('RIGRUN'), s.lastIndexOf('RIGDROP')) ? { delayMs: 15_000 } : undefined;
} });
const h = await launch(ctx, {
  appDir, armDir: path.join(ctx.RIG_DIR, 'arm'), tag: 'usage', w: 1400, h: 900,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  extraEnv: { ORCHESTRA_VOICE_DIR: voiceDir },
});
fs.writeFileSync(path.join(h.world.stubDir, 'claude'), `#!/bin/sh\nexport ANTHROPIC_BASE_URL=${api.url} ANTHROPIC_API_KEY=sk-ant-fake-rig-key HTTPS_PROXY=${api.proxyUrl} HTTP_PROXY=${api.proxyUrl} NO_PROXY=127.0.0.1,localhost\nexec ${fs.realpathSync(path.join(ctx.LIVE_HOME, '.local/bin/claude'))} "$@"\n`, { mode: 0o755 });

const { cdp } = h;
const WS = JSON.stringify(h.world.WS);
let bad = 0;
const clause = (name, ok, detail) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name} — ${detail}`); };

/** Totals of the 90-day window per part name, plus the grand total, read the way a human reads them. */
function report() {
  const raw = execFileSync(process.execPath, [path.join(appDir, 'dist-electron/cli.js'), 'feature', 'report', '--json'],
    { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: h.world.fakeHome, ORCHESTRA_HOME: h.world.ohome } });
  return JSON.parse(raw);
}
const win90 = (x) => (Array.isArray(x.windows) ? x.windows.find((w) => w.days === 90) : x.windows?.['90'] ?? x.windows?.d90) ?? {};
const count = (w) => (w.ok ?? 0) + (w.refused ?? 0) + (w.failed ?? 0);
/** The window's counts of one part (`name`), or of every feature together (no name). The report's own CLI emploi is left out: only the HUMAN-window parts are asked for. */
function totals(name) {
  const rows = report().features.flatMap((f) => (name ? (f.parts ?? []).filter((p) => p.name === name || p.part === name) : (f.parts ?? []).filter((p) => p.surface !== 'cli')));
  return rows.map(win90).reduce((a, w) => ({ n: a.n + count(w), ok: a.ok + (w.ok ?? 0), refused: a.refused + (w.refused ?? 0), failed: a.failed + (w.failed ?? 0), abandoned: a.abandoned + (w.abandoned ?? 0) }), { n: 0, ok: 0, refused: 0, failed: 0, abandoned: 0 });
}
const settle = () => sleep(3500); // past the renderer's 2 s batch delay
const click = (sel) => waitFor(() => cdp.eval(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.getClientRects().length && !x.disabled); if (!e) return false; e.click(); return true; })()`), 30_000, sel);
const has = (sel) => cdp.eval(`[...document.querySelectorAll(${JSON.stringify(sel)})].some((x) => x.getClientRects().length)`);
const shot = async (name) => fs.writeFileSync(path.join(out, `${name}.png`), await cdp.shot());
const appPid = h.app.pid;
const hostPid = () => JSON.parse(fs.readFileSync(path.join(h.world.ohome, 'host.lock'), 'utf8')).pid;

try {
  // ── C2: first, so the app's own start-up calls are inside the measure ──
  await sleep(IDLE_MS);
  const idle = totals();
  await shot('c2-idle');
  clause('C2 a window left open and untouched adds no emploi', idle.n === 0 && idle.abandoned === 0, `${IDLE_MS / 1000} s idle: ${JSON.stringify(idle)}`);

  // ── C3 + C4 ──
  await click('[aria-label="Open the Resources page"]');
  await sleep(20_000); // several refresh samples
  await settle();
  const res = totals('sampleResources');
  await shot('c3-resources');
  clause('C3 opening the Resources page is one emploi, its refreshes add none', res.n === 1, JSON.stringify(res));
  clause('C4 a window gesture is counted once, not once in the app and once in the daemon', hostPid() !== appPid && res.n === 1 && totals().n === 1, `app ${appPid}, daemon ${hostPid()}; all window emplois ${totals().n}`);
  await click('[aria-label="Open the Resources page"]');
  const before = totals();
  await cdp.eval(`window.orchestra.createScratchWorkspace().then(() => 1)`, 60_000);
  await cdp.eval(`window.__orchestraSetState({ activeId: ${WS}, view: 'structured' }); 1`);
  const made = totals('createScratchWorkspace');
  clause('C4 a call forwarded to the daemon is counted once', made.n === 1 && totals().n === before.n + 1, `${JSON.stringify(made)}; window emplois ${before.n} -> ${totals().n}`);

  // ── C1 + C5 (dictation) ──
  const dictate = async (ms) => { await click('.av-view.active .av-composer-mic'); await sleep(ms); await click('.av-view.active .av-composer-mic'); await sleep(6000); };
  await dictate(4000);
  const v1 = totals('voiceStart');
  const audio = Math.max(0, ...fs.readFileSync(sttLog, 'utf8').trim().split('\n').map(Number));
  const chunks = Math.floor(audio / 3200); // one chunk = 100 ms of 16 kHz Int16
  await shot('c1-dictation');
  clause('C1 one dictation is one emploi of voice dictation, however many audio chunks were sent', v1.n === 1 && chunks > 5, `${JSON.stringify(v1)} for >= ${chunks} chunks`);
  const all = totals();
  clause('C5 a completed dictation is not an abandon', all.abandoned === 0, JSON.stringify(all));
  fs.writeFileSync(silent, '');
  await dictate(2500);
  const v2 = totals('voiceStart');
  clause('C5 a discarded dictation is one abandon', v2.abandoned === 1 && v2.n === 2, JSON.stringify(v2));
  fs.rmSync(silent);

  // ── C5 (queued prompt) ──
  const send = (text) => cdp.eval(`window.orchestra.agentSdkSend(${WS}, ${JSON.stringify(text)}).then(() => 1)`, 90_000);
  const idleAgent = () => waitFor(async () => !(await has('.av-view.active .av-queue-row')) && (await has('.av-view.active .av-rewind-btn:not([disabled])')), 90_000, 'the turn to end');
  const queued = () => waitFor(() => has('.av-view.active .av-queue-row'), 30_000, 'the prompt in the queue tray');
  await send('RIGHOLD first');
  await sleep(1000);
  await send('second RIGRUN');
  await queued();
  await idleAgent();
  await sleep(2000);
  const kept = totals('agentSdkQueueRemove');
  clause('C5 a queued prompt that runs is not an abandon', totals().abandoned === 1 && kept.abandoned === 0, `abandons ${totals().abandoned}`);
  await send('RIGHOLD third');
  await sleep(1000);
  await send('fourth RIGDROP');
  await queued();
  await click('.av-view.active .av-queue-remove');
  await idleAgent();
  await settle();
  const removed = totals('agentSdkQueueRemove');
  await shot('c5-queue');
  clause('C5 a queued prompt removed is one abandon', totals().abandoned === 2, `${JSON.stringify(removed)}; abandons ${totals().abandoned}`);

  await send('RIGHOLD fifth');
  await sleep(1000);
  await send('sixth RIGDROP');
  await send('seventh RIGDROP');
  await waitFor(async () => (await cdp.eval(`document.querySelectorAll('.av-view.active .av-queue-row').length`)) === 2, 30_000, 'two prompts in the queue tray');
  await click('.av-view.active .av-controls-interrupt');
  await idleAgent();
  await settle();
  clause('C5 queued prompts thrown away by Interrupt are one abandon each', totals().abandoned === 4, `abandons ${totals().abandoned}`);

  // ── C5 (Rewind) ──
  const rewindTotals = () => totals('agentSdkRewind');
  await click('.av-view.active .av-rewind-btn');
  await sleep(1500);
  await click('.av-rewind-cancel');
  await settle();
  const cancelled = rewindTotals();
  clause('C5 a Rewind previewed then not applied is one abandon', cancelled.abandoned === 1 && cancelled.n === 0, JSON.stringify(cancelled));
  await click('.av-view.active .av-rewind-btn');
  await sleep(1500);
  await click('.av-rewind-confirm');
  await waitFor(async () => !(await has('.av-rewind-pop')), 30_000, 'the rewind to apply');
  await settle();
  const applied = rewindTotals();
  await shot('c5-rewind');
  clause('C5 an applied Rewind is not an abandon', applied.abandoned === 1 && applied.n === 1, JSON.stringify(applied));

  // ── C6 ──
  const threw = await cdp.eval(`window.orchestra.switchBranch(${WS}, 'no/such-branch').then(() => false, () => true)`, 30_000);
  const sw = totals('switchBranch');
  clause('C6 a window call that throws is counted failed or refused', threw && sw.failed + sw.refused === 1 && sw.ok === 0, JSON.stringify(sw));
  const said = await cdp.eval(`window.orchestra.flushQueuedPrompts('no-such-workspace').then((r) => r.ok)`, 30_000);
  const fl = totals('flushQueuedPrompts');
  clause('C6 a window call that reports a failure is counted refused', said === false && fl.refused === 1 && fl.ok === 0, JSON.stringify(fl));
} catch (e) {
  bad++;
  console.log(`FAIL drive — ${e.stack ?? e.message}`);
  await shot('failure').catch(() => {});
  console.log(fs.readFileSync(h.logFile, 'utf8').slice(-2500));
}
const left = await h.stop();
await api.stop();
console.log(`${bad ? 'RIG FAIL' : 'RIG PASS'} (${bad} bad) — processes left ${left.length}`);
process.exit(bad ? 1 : 0);
