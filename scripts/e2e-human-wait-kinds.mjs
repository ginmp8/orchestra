// #1136 — every kind of « T'attend » row on the BUILT app (real daemon, real `claude`) inside the contained rig's own headless sway, against a LOCAL
// FAKE Anthropic API (zero tokens). Invented names only.
// Usage: scripts/e2e-human-waits.sh <app-dir> [--out <dir>]
import './lib/rig-supervise.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { contain, launch, sleep, waitFor, md5 } from './lib/bloc-rig.mjs';
import { startFakeApi } from './session-budget/fake-anthropic-api.mjs';

const argv = process.argv.slice(2);
const appDir = fs.realpathSync(argv[0]);
const ctx = contain(argv);
const out = ctx.flag('--out', path.join(ctx.RIG_DIR, 'shots'));
fs.mkdirSync(out, { recursive: true });

const q = JSON.stringify;
const textOf = (m) => (typeof m?.content === 'string' ? m.content : (m?.content ?? []).map((c) => c.text ?? '').join('\n'));
let judged = 0;
const fake = await startFakeApi({
  markers: { judge: 'You read the last message a coding agent wrote' },
  keepMessages: true,
  reply: (req) => {
    const messages = Array.isArray(req.messages) ? req.messages : [];
    const done = JSON.stringify(messages.at(-1) ?? '').includes('tool_result');
    if (req.marks?.includes('judge')) {
      if (done) return { text: 'done' };
      judged++;
      const m = /⟦ATTEND:([^⟧]*)⟧/.exec(/<agent_final_message>\n([\s\S]*?)\n<\/agent_final_message>/.exec(messages.map(textOf).join('\n'))?.[1] ?? '');
      return { toolUse: { name: 'StructuredOutput', input: m ? { verdict: 'attend', sure: true, line: m[1] } : { verdict: 'termine', sure: true, line: '' } } };
    }
    const asked = messages.filter((m) => m.role === 'user').map(textOf).join('\n');
    if (done) return { text: asked.includes('⟦QUESTION⟧') ? 'Bien noté. ⟦ATTEND:Ne doit pas faire une seconde ligne⟧' : 'C’est fait.' };
    if (asked.includes('⟦QUESTION⟧')) return { toolUse: { name: 'AskUserQuestion', input: { questions: [{ question: 'Quelle couleur pour les volets ?', header: 'Couleur', multiSelect: false, options: [{ label: 'Vert', description: 'Comme la porte' }, { label: 'Gris', description: 'Comme le toit' }] }] } } };
    if (asked.includes('⟦PERMISSION⟧')) return { toolUse: { name: 'Bash', input: { command: 'touch liste-materiel.txt', description: 'Créer la liste' } } };
    if (asked.includes('⟦ERREUR⟧')) return { status: 400 };
    if (asked.includes('⟦GATE⟧')) return { toolUse: { name: 'Bash', input: { command: `${q(process.execPath)} ${q(path.join(appDir, 'dist-electron/cli.js'))} gate open --to human "Publier le catalogue ?"`, description: 'Ask the human' } } };
    const words = /⟦ATTEND:[^⟧]*⟧/.exec(asked);
    return { text: words ? `Voici où j’en suis. ${words[0]}` : 'C’est fait.' };
  },
});

// Asked in this order: oldest first.
const ASKED = [
  ['Devis toiture', '⟦ATTEND:Choisir le fournisseur des tuiles⟧', 'words'],
  ['Volets façade', '⟦QUESTION⟧', 'formal-question'],
  ['Liste matériel', '⟦PERMISSION⟧', 'permission'],
  ['Export comptable', '⟦ERREUR⟧', 'stopped'],
  ['Catalogue', '⟦GATE⟧', 'gate'],
];
const names = ASKED.map((a) => a[0]);
const idOf = (name) => `ws-hk-${names.indexOf(name) + 2}`;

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
    data.workspaces.push({ id, name: id, spaceName: name, kind: 'scratch', repoPath: '', worktreePath: dir, branch: id, baseBranch: '', createdAt: Date.now(), status: 'idle', agent: 'claude', accountId: world.account.id, ...(name === 'Liste matériel' ? { sdkPermissionMode: 'default' } : {}) });
  }
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
};

const h = await launch(ctx, { appDir, armDir: path.join(ctx.RIG_DIR, 'arm'), tag: 'hk', w: 1400, h: 900, seed,
  extraEnv: { ANTHROPIC_BASE_URL: fake.url, ANTHROPIC_API_KEY: 'sk-ant-fake-rig-key', HTTPS_PROXY: fake.proxyUrl, HTTP_PROXY: fake.proxyUrl, NO_PROXY: '127.0.0.1,localhost' } });
const { cdp } = h;
let bad = 0;
const clause = (name, ok, detail) => { if (!ok) bad++; console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`); };
const shots = new Set();
const shot = async (name) => { await sleep(600); const b = await cdp.shot(); const f = path.join(out, `${name}.png`); fs.writeFileSync(f, b); clause(`shot/${name}`, !shots.has(md5(b)), f); shots.add(md5(b)); };
const click = async (what, expr) => {
  const p = await waitFor(() => cdp.eval(`(() => { const e = ${expr}; if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return r.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`), 15000, what);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y });
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
};
const waitsNow = () => cdp.eval(`window.orchestra.listHumanWaits()`);
const rows = () => cdp.eval(`[...document.querySelectorAll('.waiting-row')].map((r) => ({ name: r.querySelector('.waiting-name').textContent, line: r.querySelector('.waiting-line').textContent }))`);
const openRow = (name) => click(`the row of ${name}`, `document.querySelector('.waiting-row[data-wait-ws=${q(idOf(name))}] .waiting-open')`);
const glyph = (name) => cdp.eval(`(() => { const r = [...document.querySelectorAll('.ws-item')].find((e) => e.innerText.includes(${q(name)})); return r?.querySelector('.ws-glyph, [role="img"]')?.getAttribute('aria-label') ?? null; })()`);
const ws = (name) => cdp.eval(`window.orchestra.listWorkspaces().then((l) => l.find((w) => w.id === ${q(idOf(name))}))`);

try {
  await cdp.eval(`window.orchestra.setWaitJudgeEnabled(true).then(() => 1)`);
  for (const [i, [name, marker]] of ASKED.entries()) {
    await cdp.eval(`window.orchestra.agentSdkSend(${q(idOf(name))}, ${q(`Avance sur ce sujet ${marker}`)}).then(() => 1)`, 60000);
    await waitFor(async () => (await waitsNow()).length === i + 1, 60000, `the wait of ${name}`);
  }
  await sleep(2000);
  const list = await waitsNow();
  clause('C1-C4 every-kind-one-list-oldest-first', list.map((w) => w.kind).join() === ASKED.map((a) => a[2]).join() && (await rows()).map((r) => r.name).join('|') === names.join('|'), JSON.stringify(list.map((w) => [w.kind, w.line])));
  const glyphs = [];
  for (const name of names) glyphs.push(await glyph(name));
  clause('C6 glyph-in-the-usual-row', glyphs.every((g) => g === 'Agent is blocked on your answer'), JSON.stringify(glyphs));
  clause('C7 no-asks-section', (await cdp.eval(`!!document.querySelector('.asks-section') || [...document.querySelectorAll('.repo-header')].some((e) => e.textContent.trim().startsWith('Asks'))`)) === false, 'no « Asks » section');
  await shot('every-kind');

  await openRow('Catalogue');
  await waitFor(() => cdp.eval(`!!document.querySelector('[data-ask-gate]')`), 15000, 'the answer row of the gate');
  clause('C2 gate-row-opens-the-asking-workspace', true, 'the answer row is above the composer');
  await shot('gate-answer-row');
  await openRow('Volets façade');
  await waitFor(() => cdp.eval(`!!document.querySelector('.av-q')`), 15000, 'the question card');
  await sleep(1500);
  clause('C5 reading-keeps-the-wait', (await waitsNow()).length === 5 && (await ws('Volets façade')).status === 'waiting', 'opened, read, still listed');
  await shot('question-opened');

  const before = judged;
  await click('an option', `document.querySelector('.av-q-option')`);
  await click('submit', `document.querySelector('.av-q-next')`);
  await waitFor(async () => !(await waitsNow()).some((w) => w.workspaceId === idOf('Volets façade')), 30000, 'the question row gone');
  await sleep(4000);
  const after = await waitsNow();
  clause('C8 no-second-row-for-a-formal-turn', after.length === 4 && judged === before, `${after.length} rows, ${judged - before} judge call(s) after the answer`);
  await shot('question-answered');

  await openRow('Export comptable');
  await sleep(1500);
  clause('C3 stopped-row-stays-after-reading', (await waitsNow()).some((w) => w.kind === 'stopped'), 'still listed');
  await shot('stopped-opened');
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
