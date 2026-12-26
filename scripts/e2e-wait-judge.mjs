// #1137 — the judging model and the judge's error count on the BUILT app (real daemon, real `claude` for the agents AND for the judge) inside the contained
// rig's own headless sway, against a LOCAL FAKE Anthropic API (zero tokens). Clauses are named after the ticket's criteria (C1, C2, C3, C6). Invented names.
// Usage: scripts/e2e-wait-judge.sh <app-dir> [--out <dir>]
import './lib/rig-supervise.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { contain, launch, sleep, waitFor, md5 } from './lib/bloc-rig.mjs';
import { startFakeApi } from './session-budget/fake-anthropic-api.mjs';
import { openSettingsMenu } from './lib/settings-menu.mjs';

const argv = process.argv.slice(2);
const appDir = fs.realpathSync(argv[0]);
const ctx = contain(argv);
const out = ctx.flag('--out', path.join(ctx.RIG_DIR, 'shots'));
fs.mkdirSync(out, { recursive: true });

// The fake model. An agent repeats the ⟦…⟧ marker of the human's message at the end of its reply; the judge's call (recognised by its system prompt)
// reads the marker and answers through the CLI's structured-output tool. The model asked for is kept.
const judgeModels = [];
const textOf = (m) => (typeof m?.content === 'string' ? m.content : (m?.content ?? []).map((c) => c.text ?? '').join('\n'));
const fake = await startFakeApi({
  markers: { judge: 'You read the last message a coding agent wrote' },
  keepMessages: true,
  reply: (req) => {
    const messages = Array.isArray(req.messages) ? req.messages : [];
    if (req.marks?.includes('judge')) {
      if (JSON.stringify(messages.at(-1) ?? '').includes('tool_result')) return { text: 'done' };
      judgeModels.push(req.model);
      const agent = /<agent_final_message>\n([\s\S]*?)\n<\/agent_final_message>/.exec(messages.map(textOf).join('\n'))?.[1] ?? '';
      const m = /⟦ATTEND:([^⟧]*)⟧/.exec(agent);
      return { toolUse: { name: 'StructuredOutput', input: m ? { verdict: 'attend', sure: true, line: m[1] } : { verdict: 'termine', sure: true, line: '' } } };
    }
    const marker = /⟦[^⟧]*⟧/.exec(textOf(messages.findLast((m) => m.role === 'user')));
    return { text: marker ? `Voici où j’en suis. ${marker[0]}` : 'Tout est prêt, dites-moi.' };
  },
});

const MISSED = 'Devis toiture';
const WRONG = 'Export comptable';
const names = [MISSED, WRONG];
const idOf = (name) => `ws-wj-${names.indexOf(name) + 2}`;

const seed = (world) => {
  const claude = path.join(world.stubDir, 'claude');
  fs.rmSync(claude);
  fs.symlinkSync(fs.realpathSync(path.join(ctx.LIVE_HOME, '.local/bin/claude')), claude);
  const file = path.join(world.ohome, 'userData', 'orchestra', 'store.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.accounts[0].env = { ANTHROPIC_API_KEY: '${ANTHROPIC_API_KEY}', ANTHROPIC_BASE_URL: '${ANTHROPIC_BASE_URL}' };
  data.workspaces[0].spaceName = 'Atelier';
  for (const name of names) {
    const id = idOf(name), dir = path.join(world.ohome, 'scratch', id);
    fs.mkdirSync(dir, { recursive: true });
    data.workspaces.push({ id, name: id, spaceName: name, kind: 'scratch', repoPath: '', worktreePath: dir, branch: id, baseBranch: '', createdAt: Date.now(), status: 'idle', agent: 'claude', accountId: world.account.id });
  }
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
};

const h = await launch(ctx, { appDir, armDir: path.join(ctx.RIG_DIR, 'arm'), tag: 'wj', w: 1400, h: 900, seed,
  extraEnv: { ANTHROPIC_BASE_URL: fake.url, ANTHROPIC_API_KEY: 'sk-ant-fake-rig-key', HTTPS_PROXY: fake.proxyUrl, HTTP_PROXY: fake.proxyUrl, NO_PROXY: '127.0.0.1,localhost' } });
const { cdp } = h;
let bad = 0;
const clause = (name, ok, detail) => { if (!ok) bad++; console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`); };
const shots = new Set();
const shot = async (name) => { await sleep(400); const b = await cdp.shot(); const f = path.join(out, `${name}.png`); fs.writeFileSync(f, b); clause(`C6 shot/${name}`, !shots.has(md5(b)), f); shots.add(md5(b)); };
const q = JSON.stringify;
const rect = (expr) => cdp.eval(`(() => { const e = ${expr}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
const move = (p) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
const click = async (selector, expr = `document.querySelector(${q(selector)})`) => {
  const p = await rect(expr);
  if (!p) throw new Error(`no element ${selector}`);
  await move(p);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
};
const waitsOf = () => cdp.eval(`window.orchestra.listHumanWaits()`);
const listed = async (name) => (await waitsOf()).some((w) => w.workspaceId === idOf(name));
const turns = () => fake.requests.filter((r) => r.type === 'model' && !r.marks?.includes('judge') && r.tools > 0).length;
/** The human writes to `name`; resolves once that turn is over and judged. */
const say = async (name, text) => {
  const before = turns(), judged = judgeModels.length;
  await cdp.eval(`window.orchestra.agentSdkSend(${q(idOf(name))}, ${q(text)}).then(() => 1)`, 60000);
  await waitFor(() => turns() > before, 60000, `the turn of ${name}`);
  await waitFor(() => judgeModels.length > judged, 60000, `the judge about ${name}`);
  await sleep(1500);
};
/** Hover the row of `name` in the tree (not its « T'attend » row), so its actions show. */
const hover = async (name) => {
  const row = `[...document.querySelectorAll('.ws-item')].find((e) => e.innerText.includes(${q(name)}))`;
  await move({ x: 900, y: 500 });
  await sleep(500);
  await cdp.eval(`${row}.scrollIntoView({ block: 'center' }); 1`);
  await sleep(300);
  await move(await rect(row));
  await waitFor(() => cdp.eval(`!!document.querySelector('.ws-row-actions-pop')`), 10000, 'the row actions');
};
const missedButton = (name) => `[data-missed-wait="${idOf(name)}"]`;
const report = () => JSON.parse(execFileSync(process.execPath, [path.join(appDir, 'dist-electron', 'cli.js'), 'feature', 'report', '--feature', 'waiting-list', '--json'],
  { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: h.world.fakeHome, ORCHESTRA_HOME: h.world.ohome, ORCHESTRA_NO_AUTOSTART: '1' } })).features[0].judge['7'];

try {
  await click(await openSettingsMenu(cdp, 'waits'));
  await waitFor(() => cdp.eval(`document.querySelector('[data-wait-judge-switch]')?.disabled === false`), 15000, 'the switch');
  await click('[data-wait-judge-switch]');
  await waitFor(() => cdp.eval(`document.querySelector('[data-wait-judge-switch]')?.getAttribute('aria-checked') === 'true'`), 15000, 'judging on');
  const select = `document.querySelector('[data-wait-judge-model]')`;
  const shownDefault = await waitFor(() => cdp.eval(`${select}?.value`), 10000, 'the model select');
  await cdp.eval(`(() => { const s = ${select}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'claude-sonnet-5-6'); s.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
  await waitFor(() => cdp.eval(`window.orchestra.waitJudgeModel().then((m) => m === 'claude-sonnet-5-6')`), 10000, 'the model saved');
  clause('C1 default-then-chosen-in-the-app', shownDefault === 'claude-haiku-5-5', `the dialog showed ${shownDefault}, the host now holds claude-sonnet-5-6`);
  await shot('settings-model');
  await click('Done', `[...document.querySelectorAll('.wait-judge-settings button')].find((b) => b.textContent.trim() === 'Done')`);

  await say(MISSED, 'Prépare le devis');
  clause('C1 next-turn-end-uses-it', judgeModels.at(-1) === 'claude-sonnet-5-6', `the judge was asked ${judgeModels.at(-1)}`);
  clause('C2 no-wait-before', !(await listed(MISSED)), `${MISSED} is not listed (« terminé »)`);
  await hover(MISSED);
  await waitFor(() => cdp.eval(`!!document.querySelector(${q(missedButton(MISSED))})`), 10000, '« il m’attendait »');
  await shot('missed-button');
  await click(missedButton(MISSED));
  await waitFor(() => listed(MISSED), 10000, 'the wait');
  const row = await cdp.eval(`(() => { const r = document.querySelector('.waiting-row[data-wait-ws=${q(idOf(MISSED))}]'); return r ? r.innerText : null; })()`);
  clause('C2 opens-a-wait', !!row && row.includes(MISSED) && row.includes('Lire le dernier message'), JSON.stringify(row));
  clause('C2 counts-one-miss', report().missed === 1, `missed = ${report().missed}`);
  await hover(MISSED);
  clause('C2 not-offered-once-listed', !(await cdp.eval(`!!document.querySelector(${q(missedButton(MISSED))})`)), 'no button on a listed workspace');
  await move({ x: 900, y: 500 });
  await shot('missed-row');

  // Same turn, a second time: listed again, not counted again.
  await click('its ✓', `document.querySelector('.waiting-row[data-wait-ws=${q(idOf(MISSED))}] .waiting-dismiss')`);
  await waitFor(async () => !(await listed(MISSED)), 10000, 'dismissed');
  await hover(MISSED);
  await click(missedButton(MISSED));
  await waitFor(() => listed(MISSED), 10000, 'listed again');
  clause('C5 one-miss-per-turn', report().missed === 1, `missed = ${report().missed}`);

  await say(WRONG, 'Exporte ⟦ATTEND:Choisir le format⟧');
  await waitFor(() => listed(WRONG), 30000, 'the judged wait');
  await click('its ✓', `document.querySelector('.waiting-row[data-wait-ws=${q(idOf(WRONG))}] .waiting-dismiss')`);
  await waitFor(async () => !(await listed(WRONG)), 10000, 'dismissed');
  await sleep(500);
  const f = report();
  clause('C3 figures-of-the-app', f.judged === 2 && f.opened === 1 && f.missed === 1 && f.nothingToDo === 1 && f.failed === 0 && f.models['claude-sonnet-5-6']?.judged === 2 && f.missedNotModel === 0, JSON.stringify(f));
} catch (err) {
  clause('rig', false, String(err?.stack ?? err));
  try { fs.writeFileSync(path.join(out, 'failure.png'), await cdp.shot()); } catch { /* */ }
} finally {
  const left = await h.stop();
  await fake.stop();
  console.log(`processes left: ${left.length}; app log ${h.logFile}; shots ${out}`);
}
console.log(bad ? `${bad} clause(s) FAILED` : 'all clauses PASS');
process.exit(bad ? 1 : 0);
