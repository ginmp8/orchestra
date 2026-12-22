// #1049 (spec #1044) — composed rig of the report's verdicts: the BUILT CLI → a unix socket serving the REAL `/call` and `/watch` routes → the REAL feature store,
// judged by `orchestra feature report`. Past days are real commands run under a clock shifted by a preload. No window, no claude.
// Run (after `pnpm run build:cli`): node --experimental-strip-types --no-warnings --import ./scripts/.r2-register.mjs scripts/feature-verdicts-flow.mjs
// → one JSON {clauses:[{clause, ok, …}]}, RC 0 = every clause ok. src/cli/feature-verdicts-rig.test.ts asserts one clause per acceptance criterion.
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkScratch } from './.scratch-guard.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.E2E_HOME ?? path.join(process.env.TMPDIR ?? os.tmpdir(), 'feature-verdicts-flow');
const root = path.join(BASE, 'r-' + process.pid);
const g = checkScratch(root, BASE);
if (!g.ok) { console.log(JSON.stringify({ ok: false, error: `SAFETY: ${g.clause} ${g.detail}` })); process.exit(3); }
fs.rmSync(root, { recursive: true, force: true });
const hostHome = path.join(root, '.orchestra');
fs.mkdirSync(hostHome, { recursive: true });
const CLI = path.join(REPO, 'dist-electron', 'cli.js');
if (!fs.existsSync(CLI)) { console.log(JSON.stringify({ ok: false, error: `${CLI} missing — pnpm run build:cli` })); process.exit(3); }
for (const k of Object.keys(process.env)) if (/^(ORCHESTRA_|CLAUDE_CONFIG_DIR|CLAUDECODE|CLAUDE_CODE_|ANTHROPIC_)/.test(k)) delete process.env[k];
process.env.ORCHESTRA_AGENT_TMP_BASE = 'off';
process.env.ORCHESTRA_HOME = hostHome;
process.env.HOME = root;

const { initPlatform } = await import(`${REPO}/src/main/platform/index.ts`);
initPlatform({
  kind: 'headless-feature-verdicts-flow', broadcast: () => {}, broadcastPtyData: () => true, canBroadcast: () => false, isFocused: () => false, notify: () => {},
  openExternal: () => {}, showItemInFolder: () => {}, openPath: () => {}, openAccountLoginUrl: () => {}, closeAccountLogin: () => {},
  getUserDataDir: () => root, getLogsDir: () => `${root}/logs`, getAppVersion: () => '0.0.0-feature-verdicts-flow', getAppMetrics: () => [],
  isEncryptionAvailable: () => false, encryptString: (s) => s, decryptString: (s) => s,
});
const { store } = await import(`${REPO}/src/main/store.ts`);
await store.load?.();
const { dispatchCallRequest } = await import(`${REPO}/src/main/call-route-host.ts`);
const { startWatchStream, closeAllWatchStreams } = await import(`${REPO}/src/main/watch-host.ts`);
const { watchHostDeps } = await import(`${REPO}/src/main/watch-wiring.ts`);
const { startFeatureMechanisms, stopFeatureMechanisms, sweepFeatureMechanisms } = await import(`${REPO}/src/main/feature-mechanisms.ts`);
const { armMechanism, noteTurnStart, noteAction } = await import(`${REPO}/src/main/feature-watch.ts`);

/** How long the host takes to answer: what makes a command slow. */
let hostDelayMs = 0;
const sock = path.join(root, 'orch.sock');
const server = http.createServer((req, res) => {
  let data = '';
  req.on('data', (c) => { data += c; });
  req.on('end', async () => {
    if (req.url === '/watch') return startWatchStream(req, res, JSON.parse(data || '{}'), watchHostDeps);
    let out = {};
    try {
      if (hostDelayMs) await new Promise((r) => setTimeout(r, hostDelayMs));
      if (req.url === '/call') out = await dispatchCallRequest(JSON.parse(data || '{}'));
      // the Browser panel's host answer; the `agent-browser` it names only sleeps for the time `wait` is asked
      else if (req.url === '/browser') out = { ok: true, binary: fakeAgentBrowser, env: {} };
    } catch (e) { out = { ok: false, error: String(e?.message ?? e), failed: true }; }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(out));
  });
});
await new Promise((r) => server.listen(sock, r));

const fakeAgentBrowser = path.join(root, 'agent-browser');
fs.writeFileSync(fakeAgentBrowser, `#!${process.execPath}\nsetTimeout(() => {}, Number(process.argv.at(-1)) || 0);\n`, { mode: 0o755 });

// The commands' clock: pinned to noon UTC so no run straddles midnight, then shifted by whole days.
const DAY = 86_400_000;
const NOON = Math.floor(Date.now() / DAY) * DAY + DAY / 2;
const clock = path.join(root, 'clock.cjs');
fs.writeFileSync(clock, `const D = Date; const off = Number(process.env.RIG_NOW) - D.now();\nglobalThis.Date = class extends D { constructor(...a) { a.length ? super(...a) : super(D.now() + off); } static now() { return D.now() + off; } };\n`);
const iso = (days) => new Date(NOON + days * DAY).toISOString().slice(0, 10);

/** One `orchestra` command on `home`, as if run `day` days from today. */
const at = (home, day, args, { bin = CLI, env = {} } = {}) => new Promise((resolve) => {
  const child = execFile(process.execPath, ['--require', clock, bin, ...args], {
    cwd: root, encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: root, ORCHESTRA_HOME: home, ORCHESTRA_SOCK: sock, ORCHESTRA_NO_AUTOSTART: '1', NO_COLOR: '1', RIG_NOW: String(NOON + day * DAY), ...env },
  }, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr }));
  child.stdin.end('');
});
const report = async (home, day = 0, extra = [], opts = {}) => {
  const r = await at(home, day, ['feature', 'report', '--json', ...extra], opts);
  if (r.code !== 0) throw new Error(`feature report failed: ${r.stderr}`);
  return JSON.parse(r.stdout);
};
/** The host starting on `home` as if `day` days from today: what starts counting the mécanismes. */
const hostStart = (home, day) => new Promise((resolve, reject) => {
  const code = `const m = await import(${JSON.stringify(`${REPO}/src/main/feature-mechanisms.ts`)}); m.startFeatureMechanisms({ home: ${JSON.stringify(home)} }); m.stopFeatureMechanisms();`;
  execFile(process.execPath, ['--require', clock, '--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', '--input-type=module', '-e', code],
    { cwd: REPO, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root, ORCHESTRA_HOME: home, RIG_NOW: String(NOON + day * DAY) } },
    (err, _out, stderr) => (err ? reject(new Error(stderr)) : resolve()));
});
const row = (rep, id) => rep.features.find((f) => f.id === id);
const brief = (rep, id) => { const f = row(rep, id); return f && { verdict: f.verdict, rule: f.rule, countedSince: f.countedSince }; };
const newHome = (name) => path.join(root, `${name}-home`);
const create = (home, day, extra = [], opts) => at(home, day, ['workspace', 'create-scratch', '--json', ...extra], opts);

const clauses = [];
const clause = (name, ok, detail = {}) => clauses.push({ clause: name, ok: !!ok, ...detail });
const step = async (name, fn) => {
  try { await fn(); } catch (e) { clause(name, false, { error: String(e?.stack ?? e).slice(0, 800) }); }
};

// ── 1: the 90-day clock
await step('clock', async () => {
  const h90 = newHome('c90');
  const h89 = newHome('c89');
  const a = await create(h90, -90);
  const b = await create(h89, -89);
  await hostStart(h90, -90);
  await hostStart(h89, -89);
  const r90 = await report(h90);
  const r89 = await report(h89);
  const text = (await at(h90, 0, ['feature', 'report'])).stdout;
  clause('clock', a.code === 0 && b.code === 0
    && row(r90, 'fork').verdict === 'remove-candidate' && row(r89, 'fork').verdict === 'too-early'
    && row(r90, 'scratch-workspace').verdict === 'remove-candidate' // used 90 days ago: out of the window
    && row(r89, 'scratch-workspace').verdict === 'too-early'
    && row(r90, 'reveil').verdict === 'remove-candidate' && /no firing/.test(row(r90, 'reveil').rule) && row(r89, 'reveil').verdict === 'too-early'
    && /Fork \[fork\][^\n]*\n {2}verdict: remove-candidate — no emploi in 90 days/.test(text)
    && /Réveil \[reveil\][^\n]*\n {3}7d: 0 firing[^\n]*\n[^\n]*\n[^\n]*\n {2}verdict: remove-candidate — no firing in 90 days/.test(text),
    { r90: [brief(r90, 'fork'), brief(r90, 'scratch-workspace'), brief(r90, 'reveil')], r89: [brief(r89, 'fork'), brief(r89, 'scratch-workspace'), brief(r89, 'reveil')] });
});

// ── 2: refused + failed
await step('failures', async () => {
  const run = async (name, ok, failed, refused) => {
    const h = newHome(name);
    await report(h, -100);
    const codes = { ok: [], failed: [], refused: [] };
    for (let i = 0; i < ok; i++) codes.ok.push((await create(h, -1)).code);
    for (let i = 0; i < failed; i++) codes.failed.push((await create(h, -1, [], { env: { ORCHESTRA_SOCK: path.join(root, 'nobody.sock') } })).code);
    for (let i = 0; i < refused; i++) codes.refused.push((await create(h, -1, ['--no-such-flag'])).code);
    const f = row(await report(h), 'scratch-workspace');
    const w = f.windows['90'];
    return { got: [w.ok, w.failed, w.refused], want: [ok, failed, refused], verdict: f.verdict, rule: f.rule, codes };
  };
  const three = await run('f3of10', 7, 2, 1);
  const two = await run('f2of10', 8, 1, 1);
  const nine = await run('f3of9', 6, 2, 1);
  const counted = [three, two, nine].every((c) => c.got.join() === c.want.join());
  clause('failures', counted && three.verdict === 'improve' && /^3 of 10 /.test(three.rule) && two.verdict === 'ok' && nine.verdict === 'ok', { three, two, nine });
});

// ── 3: a median that doubles above 1 s
await step('median', async () => {
  const run = async (name, beforeMs, lastMs) => {
    const h = newHome(name);
    await report(h, -100);
    try {
      hostDelayMs = beforeMs;
      for (let i = 0; i < 3; i++) await create(h, -45);
      hostDelayMs = lastMs;
      for (let i = 0; i < 3; i++) await create(h, -10);
    } finally { hostDelayMs = 0; }
    const f = row(await report(h), 'scratch-workspace');
    return { verdict: f.verdict, rule: f.rule, last: f.windows['30'].durations.medianMs, all: f.windows['90'].durations.count };
  };
  const slower = await run('m-slow', 740, 1750); // the command's own start adds a few ms: 0.8 s → 1.8 s as measured
  const quick = await run('m-quick', 180, 580);
  clause('median', slower.all === 6 && quick.all === 6 && slower.verdict === 'improve' && /30-day median \d+ ms, above 1 s/.test(slower.rule) && quick.verdict === 'ok', { slower, quick });
});

// ── 4: a command that waits by design is never judged on how long it waited
await step('waits', async () => {
  const h = newHome('waits');
  await report(h, -100);
  await create(hostHome, 0);
  const ws = store.workspaces.find((w) => w.kind === 'scratch' && !w.archived).id;
  const wait = (day, timeout) => at(h, day, ['agent', 'wait', ws, '--for', 'needs-input', '--timeout', timeout]);
  const codes = [];
  for (let i = 0; i < 3; i++) codes.push((await wait(-45, '200ms')).code);
  for (let i = 0; i < 3; i++) codes.push((await wait(-10, '2500ms')).code);
  closeAllWatchStreams();
  const browserWait = (day, ms) => at(h, day, ['browser', 'wait', ms], { env: { ORCHESTRA_WS_ID: ws } });
  for (let i = 0; i < 3; i++) codes.push((await browserWait(-45, '200')).code);
  for (let i = 0; i < 3; i++) codes.push((await browserWait(-10, '3000')).code);
  const rep = await report(h);
  const got = [['send-message', 'agent wait'], ['browser-panel', 'browser *']].map(([id, name]) => {
    const f = row(rep, id);
    return { id, ok: f.parts.find((p) => p.part === name).windows['90'].ok, durations: f.windows['90'].durations.count, verdict: f.verdict, rule: f.rule };
  });
  clause('waits', got.every((g) => g.ok === 6 && g.durations === 0 && g.verdict === 'ok'), { codes, got });
});

// ── 5: a filet de sécurité that never fired
await step('safety_net', async () => {
  const h = newHome('nets');
  await report(h, -100);
  await hostStart(h, -100);
  const rep = await report(h);
  const nets = rep.features.filter((f) => f.safetyNet);
  const only = async (v) => (await report(h, 0, ['--verdict', v])).features.map((f) => f.id);
  const safe = await only('safety-net');
  const remove = await only('remove-candidate');
  const text = (await at(h, 0, ['feature', 'report', '--verdict', 'safety-net'])).stdout;
  const bad = await at(h, 0, ['feature', 'report', '--verdict', 'nonsense']);
  clause('safety_net', nets.length === 4 && nets.every((f) => f.verdict === 'safety-net')
    && safe.join() === nets.map((f) => f.id).join() && remove.includes('fork') && !remove.some((id) => safe.includes(id))
    && text.includes('Plafond mémoire [memory-cap]') && !text.includes('[fork]') && bad.code === 2 && /remove-candidate/.test(bad.stderr),
    { safe, remove: remove.length, bad });
});

// ── 6: a gap inside the window — the store really is read-only for one command
const readOnlyFor = async (h, day) => {
  const file = path.join(h, 'feature-usage.sqlite');
  fs.chmodSync(file, 0o400);
  try { await create(h, day); } finally { fs.chmodSync(file, 0o600); }
};
await step('gap', async () => {
  const inside = newHome('gap-in');
  const outside = newHome('gap-out');
  await report(inside, -100);
  await report(outside, -100);
  await readOnlyFor(inside, -10);
  await readOnlyFor(outside, -95);
  const a = await report(inside);
  const b = await report(outside);
  if (process.getuid?.() === 0) return clause('gap', true, { skipped: 'root writes a read-only file' });
  clause('gap', a.gaps.join() === iso(-10) && b.gaps.join() === iso(-95)
    && row(a, 'fork').verdict === 'too-early' && /gap/.test(row(a, 'fork').rule) && row(b, 'fork').verdict === 'remove-candidate'
    && !a.features.some((f) => f.verdict === 'remove-candidate'),
    { a: [a.gaps, brief(a, 'fork')], b: [b.gaps, brief(b, 'fork')] });
});

// ── 7: a feature added later — the store is first written by a build whose catalogue has no Fork
await step('added_later', async () => {
  const src = fs.readFileSync(CLI, 'utf8');
  const needle = 'feature(12, "fork", "Fork"';
  const older = path.join(path.dirname(CLI), `cli.feature-older-${process.pid}.js`);
  fs.writeFileSync(older, src.replace(needle, 'feature(12, "fork-before", "Fork"'), { mode: 0o755 });
  try {
    const h = newHome('later');
    await report(h, -100, [], { bin: older });
    await report(h, -30);
    const now = await report(h);
    const then = await report(h, 60);
    clause('added_later', src.split(needle).length === 2
      && row(now, 'fork').countedSince === iso(-30) && row(now, 'fork').verdict === 'too-early'
      && row(now, 'rewind').countedSince === iso(-100) && row(now, 'rewind').verdict === 'remove-candidate'
      && row(then, 'fork').verdict === 'remove-candidate',
      { now: [brief(now, 'fork'), brief(now, 'rewind')], then: brief(then, 'fork') });
  } finally {
    fs.rmSync(older, { force: true });
  }
});

// ── 8: rebuilt data — past commands of a transcript, brought in by the real `feature import`
await step('rebuilt', async () => {
  const transcript = (name, daysAgo) => {
    const dir = path.join(root, `claude-${name}`);
    fs.mkdirSync(path.join(dir, 'projects', 'p'), { recursive: true });
    const lines = daysAgo.map((d, i) => JSON.stringify({
      timestamp: new Date(NOON - d * DAY).toISOString(), uuid: `${name}-${i}`,
      message: { content: [{ type: 'tool_use', id: `toolu_${name}_${i}`, name: 'Bash', input: { command: 'orchestra agent fork some-agent' } }] },
    }));
    fs.writeFileSync(path.join(dir, 'projects', 'p', 's.jsonl'), `${lines.join('\n')}\n`);
    return { env: { CLAUDE_CONFIG_DIR: dir } };
  };
  const run = async (name, countedFrom, daysAgo) => {
    const h = newHome(`rebuilt-${name}`);
    await report(h, countedFrom);
    const imported = await at(h, 0, ['feature', 'import', '--json'], transcript(name, daysAgo));
    const rep = await report(h);
    return { imported: imported.code === 0 ? JSON.parse(imported.stdout).imported : imported.stderr, rebuilt: row(rep, 'fork').windows['90'].rebuilt, ...brief(rep, 'fork') };
  };
  const young = await run('young', -30, [200, 60]);
  const old = await run('old', -100, [200]);
  clause('rebuilt', young.imported === 2 && young.rebuilt === 1 && young.countedSince === iso(-30) && young.verdict === 'too-early'
    && old.imported === 1 && old.countedSince === iso(-100) && old.verdict === 'remove-candidate',
    { young, old });
});

// ── 9: a mécanisme's firings, counted and settled by the host's own recorder, judged by the report
await step('mechanisms', async () => {
  const h = newHome('mech');
  await hostStart(h, -100);
  let now = Date.now() - 20 * 60_000;
  startFeatureMechanisms({ home: h, now: () => now, sweepMs: 3_600_000 });
  try {
    const fire = (kind, n, known) => { for (let i = 0; i < n; i++) armMechanism(kind).fired(known); };
    // Réveil, observed: 7 agents take a turn and act, 3 stay silent past the window
    for (let i = 0; i < 10; i++) armMechanism('reveil', { subjects: [`w${i}`] }).fired();
    for (let i = 0; i < 7; i++) { noteTurnStart(`w${i}`); noteAction(`w${i}`); }
    now += 11 * 60_000;
    sweepFeatureMechanisms(h);
    fire('relance', 8, 'effect'); fire('relance', 2, 'no-effect');
    // 3 of 10 judged, among 40 more that are pending or unknown
    fire('reprise', 7, 'effect'); fire('reprise', 3, 'no-effect'); fire('reprise', 20); fire('reprise', 20, 'unknown');
    // only 9 judged
    fire('vagueEndormie', 6, 'effect'); fire('vagueEndormie', 3, 'no-effect'); fire('vagueEndormie', 4); fire('vagueEndormie', 4, 'unknown');
    // 3 of 8 judged: 12 with the others would be enough, and 25 % of them
    fire('quotaResume', 5, 'effect'); fire('quotaResume', 3, 'no-effect'); fire('quotaResume', 4, 'unknown');
    const r = await report(h);
    const figures = (id) => row(r, id).figures['90'];
    const got = Object.fromEntries(['reveil', 'relance', 'auto-reprise', 'vague-endormie', 'quota-resume'].map((id) => [id, { ...brief(r, id), figures: figures(id) }]));
    const listed = (await report(h, 0, ['--verdict', 'improve'])).features.map((f) => f.id);
    clause('mechanisms',
      got.reveil.verdict === 'improve' && got.reveil.figures.effect === 7 && got.reveil.figures.noEffect === 3
      && got['auto-reprise'].verdict === 'improve' && got['auto-reprise'].figures.pending === 20 && got['auto-reprise'].figures.unknown === 20 && /^3 of 10 firings/.test(got['auto-reprise'].rule)
      && got.relance.verdict === 'ok' && got['vague-endormie'].verdict === 'ok' && got['quota-resume'].verdict === 'ok'
      && listed.join() === 'reveil,auto-reprise',
      { got, listed });
  } finally {
    stopFeatureMechanisms();
  }
});

server.close();
const ok = clauses.every((c) => c.ok);
console.log(JSON.stringify({ ok, clauses }));
if (ok) fs.rmSync(root, { recursive: true, force: true });
process.exit(ok ? 0 : 1);
