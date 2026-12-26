// #1135 — the « T'attend » section on the BUILT app (real daemon, real `claude` for the agents AND for the judge) inside the contained rig's own headless
// sway, against a LOCAL FAKE Anthropic API (zero tokens). Clauses are named after the ticket's acceptance criteria (C1–C4, C11, C14). Invented names only.
// Usage: scripts/e2e-human-waits.sh <app-dir> [--out <dir>]
import './lib/rig-supervise.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { contain, launch, sleep, waitFor, md5 } from './lib/bloc-rig.mjs';
import { startFakeApi } from './session-budget/fake-anthropic-api.mjs';
import { openSettingsMenu } from './lib/settings-menu.mjs';

const argv = process.argv.slice(2);
const appDir = fs.realpathSync(argv[0]);
const ctx = contain(argv);
const out = ctx.flag('--out', path.join(ctx.RIG_DIR, 'shots'));
fs.mkdirSync(out, { recursive: true });

// The fake model. An agent repeats the ⟦…⟧ marker of the human's message at the end of its reply; the judge's call (recognised by its system prompt)
// reads the marker in the agent's final message and answers through the CLI's structured-output tool.
const judged = [];
const textOf = (m) => (typeof m?.content === 'string' ? m.content : (m?.content ?? []).map((c) => c.text ?? '').join('\n'));
const fake = await startFakeApi({
  markers: { judge: 'You read the last message a coding agent wrote' },
  keepMessages: true,
  reply: (req) => {
    const messages = Array.isArray(req.messages) ? req.messages : [];
    if (req.marks?.includes('judge')) {
      if (JSON.stringify(messages.at(-1) ?? '').includes('tool_result')) return { text: 'done' };
      const input = messages.map(textOf).join('\n');
      judged.push(input);
      const agent = /<agent_final_message>\n([\s\S]*?)\n<\/agent_final_message>/.exec(input)?.[1] ?? '';
      const m = /⟦(ATTEND|DOUBT):([^⟧]*)⟧/.exec(agent);
      return { toolUse: { name: 'StructuredOutput', input: m ? { verdict: 'attend', sure: m[1] === 'ATTEND', line: m[2] } : { verdict: 'termine', sure: true, line: '' } } };
    }
    const marker = /⟦[^⟧]*⟧/.exec(textOf(messages.findLast((m) => m.role === 'user')));
    return { text: marker ? `Voici où j’en suis. ${marker[0]}` : 'C’est fait.' };
  },
});

// Oldest first is the order they are asked in.
const ASKED = [
  ['Devis toiture', 'ATTEND', 'Choisir le fournisseur des tuiles'],
  ['Export comptable', 'DOUBT', 'Relire le format de l’export'],
  ['Relance fournisseur', 'ATTEND', 'Valider l’envoi de la relance'],
  ['Planning atelier', 'ATTEND', 'Donner la date de livraison'],
  ['Note de service', 'ATTEND', 'Approuver le texte de la note'],
  ['Commande de stock', 'ATTEND', 'Confirmer la quantité à commander'],
  ['Accès au dépôt', 'ATTEND', 'Donner l’accès au dépôt'],
];
const DONE = 'Rapport hebdo';
const PRIVATE = 'Journal privé';
const names = [...ASKED.map((a) => a[0]), DONE, PRIVATE];
const idOf = (name) => `ws-hw-${names.indexOf(name) + 2}`;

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

const h = await launch(ctx, { appDir, armDir: path.join(ctx.RIG_DIR, 'arm'), tag: 'hw', w: 1400, h: 900, seed,
  extraEnv: { ANTHROPIC_BASE_URL: fake.url, ANTHROPIC_API_KEY: 'sk-ant-fake-rig-key', HTTPS_PROXY: fake.proxyUrl, HTTP_PROXY: fake.proxyUrl, NO_PROXY: '127.0.0.1,localhost' } });
const { cdp } = h;
let bad = 0;
const clause = (name, ok, detail) => { if (!ok) bad++; console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`); };
const shots = new Set();
const shot = async (name) => { await sleep(400); const b = await cdp.shot(); const f = path.join(out, `${name}.png`); fs.writeFileSync(f, b); clause(`C14 shot/${name}`, !shots.has(md5(b)), f); shots.add(md5(b)); };
const q = JSON.stringify;
const rect = (expr) => cdp.eval(`(() => { const e = ${expr}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
const move = (p) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
const click = async (selector, expr = `document.querySelector(${q(selector)})`) => {
  const p = await rect(expr);
  if (!p) throw new Error(`no element ${selector}`);
  await move(p);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
};
const section = () => cdp.eval(`(() => { const s = document.querySelector('.waiting-section'); if (!s) return null;
  return { rows: [...s.querySelectorAll('.waiting-row')].map((r) => ({ ws: r.dataset.waitWs, line: r.querySelector('.waiting-line').textContent, name: r.querySelector('.waiting-name').textContent, age: r.querySelector('.waiting-sub i').textContent,
      fits: r.scrollWidth <= r.clientWidth + 1 })), more: s.querySelector('.waiting-more')?.textContent ?? null, count: s.querySelector('.waiting-head b').textContent,
    first: s.compareDocumentPosition(document.querySelector('.ws-list .ws-item')) === Node.DOCUMENT_POSITION_FOLLOWING }; })()`);
const activeRow = () => cdp.eval(`document.querySelector('.ws-item.active')?.innerText ?? ''`);
const listed = () => cdp.eval(`window.orchestra.listHumanWaits().then((l) => l.map((w) => w.workspaceId))`);
const turns = () => fake.requests.filter((r) => r.type === 'model' && !r.marks?.includes('judge') && r.tools > 0).length;
/** The human writes to `name`; resolves once that turn is over. */
const say = async (name, text) => {
  const before = turns();
  await cdp.eval(`window.orchestra.agentSdkSend(${q(idOf(name))}, ${q(text)}).then(() => 1)`, 60000);
  await waitFor(() => turns() > before, 60000, `the turn of ${name}`);
  await waitFor(() => cdp.eval(`window.orchestra.listWorkspaces().then((l) => l.find((w) => w.id === ${q(idOf(name))})?.status !== 'running')`), 30000, `${name} idle`);
};
const sidebar = async (px) => {
  await cdp.eval(`localStorage.setItem('orchestra.sidebarWidthPx', '${px}'); location.reload(); 1`);
  await sleep(1500);
  await waitFor(() => cdp.eval(`!!window.__orchestraSetState && !!document.querySelector('.waiting-section .waiting-row')`), 60000, `the section at ${px}px`);
};

try {
  clause('C3 absent-when-empty', (await section()) === null, 'no section before anything waits');

  await click(await openSettingsMenu(cdp, 'waits'));
  const sw = () => cdp.eval(`document.querySelector('[data-wait-judge-switch]')?.getAttribute('aria-checked') ?? null`);
  const off = await waitFor(async () => (await cdp.eval(`!document.querySelector('[data-wait-judge-switch]')?.disabled`)) && sw(), 15000, 'the switch');
  await shot('settings-off');
  await click('[data-wait-judge-switch]');
  await waitFor(async () => (await sw()) === 'true', 15000, 'judging on');
  clause('C11 off-by-default-then-on', off === 'false' && (await cdp.eval(`window.orchestra.waitJudgeEnabled()`)) === true, `switch was ${off}, the host holds true`);
  await click('Done', `[...document.querySelectorAll('.wait-judge-settings button')].find((b) => b.textContent.trim() === 'Done')`);

  const row = `[...document.querySelectorAll('.ws-item')].find((e) => e.innerText.includes(${q(PRIVATE)}))`;
  await cdp.eval(`${row}.scrollIntoView({ block: 'center' }); 1`);
  await sleep(300);
  await move(await rect(row));
  await waitFor(() => cdp.eval(`!!document.querySelector('[data-judging-toggle=${q(idOf(PRIVATE))}]')`), 10000, 'the row actions');
  await shot('exclude-button');
  await click(`[data-judging-toggle="${idOf(PRIVATE)}"]`);
  await waitFor(() => cdp.eval(`window.orchestra.listWorkspaces().then((l) => l.find((w) => w.id === ${q(idOf(PRIVATE))}).judgingExcluded === true)`), 10000, 'excluded');
  clause('C11 exclusion-in-the-app', true, `${PRIVATE} excluded from its row`);
  await move({ x: 900, y: 500 });
  await cdp.eval(`document.querySelector('.ws-list').scrollTop = 0; 1`);

  await say(PRIVATE, 'Contenu confidentiel ⟦ATTEND:Ne doit pas apparaître⟧');
  await say(DONE, 'Prépare le rapport de la semaine');
  for (const [i, [name, kind, line]] of ASKED.entries()) {
    await say(name, `Avance sur ce sujet ⟦${kind}:${line}⟧`);
    await waitFor(async () => (await listed()).length === i + 1, 30000, `the wait of ${name}`);
  }
  await sleep(1500);
  const s = await section();
  clause('C1 one-row-per-waiting-turn', s.rows[0].line === ASKED[0][2] && s.rows[0].name === ASKED[0][0] && /^\d+ min$/.test(s.rows[0].age) && s.count === '7', JSON.stringify(s.rows[0]));
  const ids = await listed();
  clause('C2 termine-nothing-unsure-marked', !ids.includes(idOf(DONE)) && s.rows[1].age === 'pas sûr', `unsure row « ${s.rows[1].age} »; ${DONE} listed: ${ids.includes(idOf(DONE))}`);
  clause('C10 excluded-never-read', !ids.includes(idOf(PRIVATE)) && !judged.some((j) => j.includes('confidentiel')), `${judged.length} judge calls, none about ${PRIVATE}`);
  clause('C3 oldest-first-five-then-more', s.first && s.rows.map((r) => r.name).join('|') === ASKED.slice(0, 5).map((a) => a[0]).join('|') && s.more === 'Voir les 2 autres', `${s.rows.map((r) => r.name).join(', ')} · ${s.more}`);
  await shot('five-and-more');
  // The section stays put while the list scrolls (the list is shortened here so that it always overflows).
  const pin = await cdp.eval(`(() => { const s = document.querySelector('.waiting-section'), l = document.querySelector('.ws-list'); l.style.maxHeight = '80px';
    const before = s.getBoundingClientRect().top; l.scrollTop = 9999; const r = { scrolled: l.scrollTop, moved: s.getBoundingClientRect().top - before };
    l.scrollTop = 0; l.style.maxHeight = ''; return r; })()`);
  clause('C3 stays-while-list-scrolls', pin.scrolled > 0 && pin.moved === 0, JSON.stringify(pin));
  await click('.waiting-more');
  const all = await waitFor(async () => { const x = await section(); return x.rows.length === 7 ? x : null; }, 10000, 'all rows');
  clause('C3 voir-les-autres', all.rows.map((r) => r.name).join('|') === ASKED.map((a) => a[0]).join('|') && all.more === 'Réduire', all.rows.map((r) => r.name).join(', '));

  const atelier = await activeRow();
  await click('open the first row', `document.querySelector('.waiting-row .waiting-open')`);
  await waitFor(async () => (await activeRow()).includes(ASKED[0][0]), 10000, 'the workspace opened');
  await sleep(2000);
  clause('C4 click-opens-and-reading-keeps', !atelier.includes(ASKED[0][0]) && (await listed()).includes(idOf(ASKED[0][0])), `opened ${ASKED[0][0]}, still listed`);
  await shot('opened-row');

  await click('the second row’s ✓', `document.querySelectorAll('.waiting-row .waiting-dismiss')[1]`);
  await waitFor(async () => !(await listed()).includes(idOf(ASKED[1][0])), 10000, 'dismissed');
  await say(ASKED[0][0], 'Prends le premier');
  await waitFor(async () => !(await listed()).includes(idOf(ASKED[0][0])), 15000, 'answered');
  await sleep(1000);
  const left = await waitFor(async () => { const x = await section(); return x?.count === '5' ? x : null; }, 10000, 'five rows left');
  clause('C4 gone-after-answer-or-rien-a-faire', !left.rows.some((r) => r.name === ASKED[0][0] || r.name === ASKED[1][0]) && left.more === null, `left: ${left.rows.map((r) => r.name).join(', ')}`);

  for (const [px, tag] of [[240, 'narrow'], [560, 'wide']]) {
    await sidebar(px);
    const x = await section();
    const width = await cdp.eval(`Math.round(document.querySelector('.waiting-section').getBoundingClientRect().width)`);
    clause(`C14 ${tag}-sidebar`, width <= px && x.rows.every((r) => r.fits && r.line && r.name && r.age), `section ${width}px of ${px}px, ${x.rows.length} rows, nothing overflows`);
    await shot(`sidebar-${tag}`);
  }

  while ((await section()) !== null) {
    const n = (await listed()).length;
    await click('a ✓', `document.querySelector('.waiting-row .waiting-dismiss')`);
    await waitFor(async () => (await listed()).length === n - 1, 10000, 'one less');
    await sleep(200);
  }
  clause('C3 absent-again', (await section()) === null, 'every row dismissed, the section is gone');
  await shot('empty');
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
