// #406 / #1164 — unit-level must-FAIL proof for the out-of-sight drive: each mutant is applied IN PLACE to the real source, the test that owns the clause
// must go RED, and the file is restored byte-exact (cmp'd against a backup) whatever happens (also on SIGINT / SIGTERM). Each `from` string is checked
// LIVE (exactly one occurrence), so a drifted source fails loudly instead of "killing" nothing.
// Run: node scripts/mutate-hidden-drive.mjs [--check-anchors] [id ...]   (exit 0 = baseline green AND every mutant killed AND every file restored)
// Built-bundle mutants (the real app, real rig) live in scripts/e2e-browser-hidden-drive.mjs (`--mutant <name>`); this script needs no Electron.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const BP = 'src/main/browser-panel.ts';
const CORE = 'src/shared/cdp-proxy-core.ts';
const DRIVE = 'src/shared/browser-hidden-drive.ts';
const TABS = 'src/main/browser-panel-tabs.test.ts';
const CORE_T = 'src/shared/cdp-proxy-core-hidden-drive.test.ts';
const DRIVE_T = 'src/shared/browser-hidden-drive.test.ts';
const CAP = 'if (!(await drawnFrame(wc, deadline))) return null;';
const BOUNDS = 'for (const tab of panel.tabs) tab.view.setBounds(panel.attachedId === tab.id ? rect : parkedBounds(rect));';

const MUTANTS = [
  { id: 'lease-forgotten-on-removeView', file: BP, test: TABS, pattern: 'closing a tab under a lease',
    from: '      liveContents(tab)?.setBackgroundThrottling(true); // the lease dies', to: '      // the lease dies' },
  { id: 'new-tab-left-visible', file: BP, test: TABS, pattern: 'hidden child of the window, outside it',
    from: "  tab.view.setVisible(false);\n  tab.surface = 'hidden';\n}", to: "  tab.surface = 'hidden';\n}" },
  { id: 'action-never-parks', file: BP, test: TABS, pattern: 'with no pane ever opened',
    from: '    if (d.park) parkView(wsId, tab);\n', to: '' },
  { id: 'parked-view-on-screen', file: BP, test: TABS, pattern: 'with no pane ever opened',
    from: "  tab.view.setBounds(parkedBounds(pane));\n  if (tab.surface === 'detached')", to: "  if (pane) tab.view.setBounds(pane);\n  if (tab.surface === 'detached')" },
  { id: 'closed-pane-stays-on-screen', file: BP, test: TABS, pattern: 'the human opens the pane while an agent acts',
    from: '    tab.view.setBounds(parkedBounds(tab.view.getBounds())); // FIRST: off screen before anything else\n', to: '' },
  { id: 'closed-pane-blinds-the-agent', file: BP, test: TABS, pattern: 'the human opens the pane while an agent acts',
    from: 'if (!acting) tab.view.setVisible(false);', to: 'tab.view.setVisible(false);' },
  { id: 'resize-brings-a-background-tab-on-screen', file: BP, test: TABS, pattern: 'WITHOUT bringing one on screen',
    from: BOUNDS, to: 'for (const tab of panel.tabs) tab.view.setBounds(rect);' },
  { id: 'lease-end-leaves-the-view-drawn', file: BP, test: TABS, pattern: 'with no pane ever opened',
    from: "      if (tab.surface === 'parked') {", to: '      if (false as boolean) {' },
  { id: 'lease-end-hides-the-shown-tab', file: BP, test: TABS, pattern: 'lease ending while the human looks',
    from: "      if (tab.surface === 'parked') {", to: "      if ((tab.surface as string) !== 'hidden') {" },
  { id: 'first-frame-returned', file: BP, test: TABS, pattern: 'throws it away', from: CAP, to: 'return drawnFrame(wc, deadline);' },
  { id: 'no-settle-between-the-two-copies', file: BP, test: TABS, pattern: 'settle delay',
    from: '  await new Promise((r) => setTimeout(r, FRAME_SETTLE_MS));\n', to: '' },
  { id: 'navigated-tab-left-unthrottled', file: BP, test: TABS, pattern: 'throttled again once a new document',
    from: "  wc.on('did-navigate', rethrottle);\n  wc.on('did-stop-loading', rethrottle);\n", to: '' },
  { id: 'input-not-gated-on-a-frame', file: BP, test: TABS, pattern: 'is REFUSED, not sent into the void',
    from: '    if (!(await freshFrame(wc))) {', to: '    if (false as boolean) {' },
  { id: 'framed-mark-survives-a-navigation', file: BP, test: TABS, pattern: 'once per drawn document',
    from: '    framedTabs.delete(tab); // a new document has no frame yet\n', to: '' },
  { id: 'release-waits-for-a-frame', file: CORE, test: CORE_T, pattern: 'RELEASE is not',
    from: " || params?.type === 'keyUp' || params?.type === 'mouseReleased'", to: '' },
  { id: 'copy-before-the-frame-is-presented', file: BP, test: TABS, pattern: 'present the current state',
    from: '    await within<unknown>(wc.executeJavaScript(PRESENTED).catch(() => 0), 500, 0);\n', to: '' },
  { id: 'off-viewport-element-captured', file: BP, test: TABS, pattern: 'never a blank or cut',
    from: '    if (clipOutsideViewport(opts.clip, view.width, view.height)) throw new Error(OUTSIDE_VIEWPORT_MESSAGE);\n', to: '' },
  { id: 'human-navigation-focuses-at-load-end', file: BP, test: TABS, pattern: 'when it STARTS',
    from: "  const loading = loadIn(tab, to);\n  focusIfShown(tab);", to: "  const loading = loadIn(tab, to);\n  await loading;\n  focusIfShown(tab);" },
  { id: 'navigation-takes-the-keyboard', file: BP, test: TABS, pattern: 'never takes the native keyboard',
    from: '      focusOnNavigation: false,\n', to: '' },
  { id: 'agent-tab-not-followed', file: BP, test: TABS, pattern: 'opens the pane on it',
    from: '  if (panel) followAgent(panel, tab);\n', to: '' },
  { id: 'no-frame-not-waited-for', file: BP, test: TABS, pattern: 'document with no frame yet',
    from: '    if (Date.now() >= deadline) return null;\n', to: '    return null;\n' },
  { id: 'captures-of-one-tab-overlap', file: BP, test: TABS, pattern: 'never overlap',
    from: '(captureQueue.get(tab) ?? Promise.resolve()).then(() => captureTabFrameNow(wsId, tab.id, opts))', to: 'captureTabFrameNow(wsId, tab.id, opts)' },
  { id: 'core-lease-never-capped', file: CORE, test: CORE_T, pattern: 'HANGS on a client',
    from: 'if (c?.closed || Date.now() - t0 >= this.leaseMaxMs) {', to: 'if (c?.closed) {' },
  { id: 'core-dispatches-for-a-client-that-left', file: CORE, test: CORE_T, pattern: 'disconnects while the lease is still being TAKEN',
    from: 'if (c?.closed) { // the client gave up while the lease was being taken', to: 'if (false as boolean) { // the client gave up while the lease was being taken' },
  { id: 'core-forgets-the-device-metrics-override', file: CORE, test: CORE_T, pattern: 'told when the agent has an Emulation',
    from: "      if (method === 'Emulation.setDeviceMetricsOverride') st.metricsOverride = true;", to: "      if (method === 'Emulation.setDeviceMetricsOverride') st.metricsOverride = false;" },
  { id: 'scaled-clip-not-refused', file: DRIVE, test: DRIVE_T, pattern: 'hiddenCaptureRefusal',
    from: "if ((typeof scale === 'number' && scale !== 1) || info.deviceMetricsOverride) return DEVICE_METRICS_MESSAGE;", to: 'if (info.deviceMetricsOverride) return DEVICE_METRICS_MESSAGE;' },
  { id: 'scaled-clip-below-1-allowed', file: DRIVE, test: DRIVE_T, pattern: 'hiddenCaptureRefusal',
    from: "(typeof scale === 'number' && scale !== 1)", to: "(typeof scale === 'number' && scale > 1)" },
];

if (process.argv.includes('--check-anchors')) { // dry: every mutant string occurs exactly once; nothing is written or run
  let dead = 0;
  for (const m of MUTANTS) {
    const n = fs.readFileSync(path.join(ROOT, m.file), 'utf8').split(m.from).length - 1;
    if (n !== 1) { dead++; console.log(`BAD  ${m.id} (${n}x in ${m.file})`); }
  }
  console.log(`${MUTANTS.length - dead}/${MUTANTS.length} live`);
  process.exit(dead ? 1 : 0);
}

const only = process.argv.slice(2);
const env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR ?? os.tmpdir() };
const node = (...a) => spawnSync('node', ['--test', '--experimental-strip-types', ...a], { cwd: ROOT, encoding: 'utf8', env });
const backups = new Map();
const backup = (file) => {
  if (!backups.has(file)) {
    const b = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mhd-')), path.basename(file));
    fs.copyFileSync(path.join(ROOT, file), b);
    backups.set(file, b);
  }
  return backups.get(file);
};
const restoreAll = () => {
  let ok = true;
  for (const [file, b] of backups) {
    fs.copyFileSync(b, path.join(ROOT, file));
    const same = fs.readFileSync(b).equals(fs.readFileSync(path.join(ROOT, file)));
    console.log(`restored ${file} byte-exact: ${same}`);
    ok &&= same;
  }
  return ok;
};
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { restoreAll(); process.exit(130); });

let ok = true;
try {
  for (const t of [...new Set(MUTANTS.map((m) => m.test))]) {
    const r = node(t);
    const green = r.status === 0 && /# fail 0/.test(r.stdout) && /# skipped 0/.test(r.stdout);
    console.log(`baseline ${t}: ${green ? 'green' : 'RED'}`);
    ok &&= green;
  }
  if (!ok) throw new Error('baseline is not green: no mutant result would mean anything');
  for (const m of MUTANTS.filter((x) => !only.length || only.includes(x.id))) {
    const b = backup(m.file);
    const src = fs.readFileSync(b, 'utf8');
    const n = src.split(m.from).length - 1;
    if (n !== 1) { console.log(`INVALID  ${m.id}: the mutant string occurs ${n}x in ${m.file} (must be exactly 1) — the source drifted, update the mutant`); ok = false; continue; }
    fs.writeFileSync(path.join(ROOT, m.file), src.replace(m.from, () => m.to));
    const r = node('--test-name-pattern', m.pattern, m.test);
    fs.copyFileSync(b, path.join(ROOT, m.file));
    const failed = /^not ok /m.test(r.stdout), ran = /^ok |^not ok /m.test(r.stdout);
    const killed = r.status !== 0 && failed && ran;
    console.log(`${killed ? 'KILLED  ' : 'SURVIVED'} ${m.id}  <- ${killed ? (r.stdout.match(/^not ok \d+ - .{0,90}/m) ?? [''])[0] : `test pattern /${m.pattern}/ stayed green or did not run`}`);
    ok &&= killed;
  }
} finally {
  ok = restoreAll() && ok;
}
console.log(ok ? `\n${MUTANTS.length} mutants defined; all selected killed; all clean` : '\nFAILED');
process.exit(ok ? 0 : 1);
