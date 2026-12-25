// #1137 — the judging model and the judge's error count, wired as the product wires them: the composer's handler → the REAL session queue and `consume`
// loop (only the SDK's `query` is replaced) → the REAL judge host → a REAL child process on the workspace's account (only the `claude` program is
// replaced) → the REAL stores → the REAL CLI through the REAL hooks socket. Run by wait-judge-figures-criteria.test.ts under scripts/.r2-register.mjs.
// All names and messages are invented (public repo).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-fig-'));
for (const k of Object.keys(process.env)) if (k.startsWith('ORCHESTRA_')) delete process.env[k];
delete process.env.CLAUDE_CONFIG_DIR;
process.env.ORCHESTRA_HOME = path.join(root, '.orchestra');
process.env.HOME = root;
process.env.XDG_RUNTIME_DIR = root; // the hooks socket stays in the scratch dir
process.env.DOCKER_HOST = 'unix:///nonexistent-docker.sock';
const bin = path.join(root, 'bin');
process.env.PATH = `${bin}:${process.env.PATH}`;
fs.mkdirSync(process.env.ORCHESTRA_HOME, { recursive: true });
fs.mkdirSync(bin, { recursive: true });
const CALLS = path.join(root, 'judge-calls.jsonl');

// The judge's model: a `claude` that logs which model it was asked for and answers what the agent's final message asks for.
fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}
const fs = require('fs');
const argv = process.argv.slice(2);
if (argv.includes('--version')) { console.log('2.1.355 (Claude Code)'); process.exit(0); }
let input = '';
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', async () => {
  fs.appendFileSync(${JSON.stringify(CALLS)}, JSON.stringify({ model: argv[argv.indexOf('--model') + 1], input }) + '\\n');
  const agent = /<agent_final_message>\\n([\\s\\S]*?)\\n<\\/agent_final_message>/.exec(input)?.[1] ?? '';
  if (agent.includes('[[GATE]]')) while (!fs.existsSync(${JSON.stringify(path.join(root, 'release'))})) await new Promise((r) => setTimeout(r, 25));
  if (agent.includes('[[FAIL]]')) { console.error('boom'); process.exit(1); }
  const m = /\\[\\[(ATTEND|DOUBT|DONE)(?::([^\\]]*))?\\]\\]/.exec(agent);
  const out = !m || m[1] === 'DONE' ? { verdict: 'termine', sure: true, line: '' } : { verdict: 'attend', sure: m[1] === 'ATTEND', line: m[2] };
  console.log(JSON.stringify({ is_error: false, result: '', structured_output: out }));
});
`, { mode: 0o755 });

const { initPlatform } = await import('./platform/index.ts');
initPlatform({
  kind: 'headless-wait-figures-test', broadcast: () => {}, broadcastPtyData: () => true, canBroadcast: () => false, isFocused: () => false, notify: () => {},
  openExternal: () => {}, showItemInFolder: () => {}, openPath: () => {}, openAccountLoginUrl: () => {}, closeAccountLogin: () => {},
  getUserDataDir: () => root, getLogsDir: () => `${root}/logs`, getAppVersion: () => '0.0.0-test', getAppMetrics: () => [],
  isEncryptionAvailable: () => false, encryptString: (s: string) => Buffer.from(s, 'utf8'), decryptString: (b: Buffer) => b.toString('utf8'),
} as never);
const { initLogger } = await import('./logger.ts');
initLogger();

const { store } = await import('./store.ts');
await (store as unknown as { load?: () => Promise<void> }).load?.();
const sdk = await import('./agent-sdk.ts');
const hooks = await import('./hooks-server.ts');
const { apiHandlers } = await import('./api-handlers.ts');
const judgeHost = await import('./wait-judge-host.ts');
const figures = await import('./wait-figures.ts');
const waits = await import('./human-waits.ts');

// ---------- the fake SDK: the CLI side of a session ----------
/** What the agent says at the end of its next turns, per workspace. */
const says = new Map<string, string[]>();
const cwdToWs = new Map<string, string>();
sdk.__setQueryFactoryForTests((({ prompt, options }: { prompt: AsyncIterable<unknown>; options?: { cwd?: string } }) => {
  const ws = cwdToWs.get(options?.cwd ?? '') ?? '?';
  const out: unknown[] = [];
  let notify: (() => void) | null = null;
  const push = (m: unknown): void => { out.push(m); notify?.(); notify = null; };
  let closed = false;
  const result = (): void => push({ type: 'result', subtype: 'success', session_id: `s-${ws}`, is_error: false, num_turns: 1, duration_ms: 1, total_cost_usd: 0, result: says.get(ws)?.shift() ?? 'done' });
  push({ type: 'system', subtype: 'init', session_id: `s-${ws}`, tools: [], slash_commands: [] });
  void (async () => {
    for await (const _ of prompt) setTimeout(result, 20);
  })().catch(() => {});
  return {
    async *[Symbol.asyncIterator]() {
      while (!closed) {
        while (out.length) yield out.shift();
        await new Promise<void>((r) => { notify = r; });
      }
    },
    close: () => { closed = true; notify?.(); },
    interrupt: async () => {},
    request: async () => ({ subtype: 'success' }),
    setModel: async () => {}, setPermissionMode: async () => {}, applyFlagSettings: async () => {},
    mcpServerStatus: async () => [], supportedCommands: async () => [], supportedModels: async () => [],
    getContextUsage: async () => { await new Promise(() => {}); },
  };
}) as never);

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async (pred: () => boolean, what: string, ms = 15_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
};

const calls = (): Array<{ model: string; input: string }> => (fs.existsSync(CALLS) ? fs.readFileSync(CALLS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

/** The window's own handlers. */
const app = apiHandlers as unknown as {
  agentSdkSend(id: string, text: string): Promise<void>;
  waitJudgeModel(): Promise<string>;
  setWaitJudgeModel(model: string): Promise<string>;
  markMissedWait(id: string): Promise<{ ok: boolean; counted?: boolean; error?: string }>;
  settleHumanWait(id: string, how: string): Promise<{ ok: boolean }>;
};

let n = 0;
async function workspace(name: string): Promise<string> {
  const id = `ws-fig-${++n}`;
  const dir = path.join(root, 'trees', id);
  fs.mkdirSync(dir, { recursive: true });
  cwdToWs.set(dir, id);
  await store.upsertWorkspace({ id, name: id, branch: id, spaceName: name, kind: 'scratch', repoPath: '', worktreePath: dir, status: 'idle', createdAt: Date.now(), hasInput: false } as never);
  return id;
}
/** One whole human turn: the agent says `reply`; waits until the judge has been asked and its verdict applied. */
async function humanTurn(ws: string, reply: string, ask = 'go on'): Promise<void> {
  const before = calls().length;
  says.set(ws, [reply]);
  await app.agentSdkSend(ws, ask);
  await until(() => calls().length > before, `the judge about ${reply}`);
  await sleep(300);
}

const cli = (argv: string[]): Promise<{ code: number; out: string; err: string }> =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', '--input-type=module', '-e', "const { runCli } = await import('./src/cli/index.ts'); await runCli(process.argv.slice(1));", '--', ...argv], {
      cwd: ROOT,
      env: { PATH: process.env.PATH, HOME: root, ORCHESTRA_HOME: process.env.ORCHESTRA_HOME, XDG_RUNTIME_DIR: root, ORCHESTRA_SOCK: hooks.getHookSocketPath()!, ORCHESTRA_NO_AUTOSTART: '1' },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code: code ?? -1, out, err }));
  });

interface ByModel { judged: number; opened: number; unsure: number; missed: number; nothingToDo: number; failed: number }
interface Figures extends ByModel { missedNotModel: number; models: Record<string, ByModel> }
/** The figures as `orchestra feature report` gives them, per window. */
async function report(): Promise<Record<'7' | '30' | '90', Figures>> {
  const r = await cli(['feature', 'report', '--feature', 'waiting-list', '--json']);
  assert.equal(r.code, 0, r.err || r.out);
  return JSON.parse(r.out).features[0].judge;
}
const NONE: ByModel = { judged: 0, opened: 0, unsure: 0, missed: 0, nothingToDo: 0, failed: 0 };
const ZERO: Figures = { ...NONE, missedNotModel: 0, models: {} };

before(async () => {
  await hooks.startHooksServer();
  figures.startWaitFigures();
  judgeHost.startWaitJudgeHost();
  await store.setWaitJudgeEnabled(true);
});
after(async () => {
  judgeHost.stopWaitJudgeHost();
  figures.stopWaitFigures();
  hooks.stopHooksServer();
  fs.rmSync(root, { recursive: true, force: true });
});

/** What this run wrote that the figures must never hold. */
const PRIVATE_WORDS = ['Which supplier', 'Choisir le fournisseur', 'Relire la note', 'Devis toiture', 'Commande de stock', 'envoie la suite', 'ws-fig-'];

test('1. the model is a setting of the app and the CLI; the next turn end uses it with no restart; an unknown model is refused with a reason', async () => {
  const ws = await workspace('Export comptable');
  assert.equal(await app.waitJudgeModel(), 'claude-haiku-5-5', 'Haiku 5.5 by default');
  await humanTurn(ws, 'Done. [[DONE]]');
  assert.equal(calls().at(-1)!.model, 'claude-haiku-5-5');

  const set = await cli(['settings', 'set', 'wait-judge.model', 'claude-sonnet-5-6']);
  assert.equal(set.code, 0, set.err || set.out);
  assert.equal((await cli(['settings', 'get', 'wait-judge.model'])).out.trim(), 'claude-sonnet-5-6');
  await humanTurn(ws, 'Done again. [[DONE]]');
  assert.equal(calls().at(-1)!.model, 'claude-sonnet-5-6', 'the CLI choice, at the very next turn end');

  assert.equal(await app.setWaitJudgeModel('claude-opus-5-6'), 'claude-opus-5-6');
  await humanTurn(ws, 'Done once more. [[DONE]]');
  assert.equal(calls().at(-1)!.model, 'claude-opus-5-6', 'the app choice, at the very next turn end');

  for (const argv of [['settings', 'set', 'wait-judge.model', 'gpt-9'], ['settings', 'set-wait-judge-model', 'claude-haiku-9']]) {
    const bad = await cli(argv);
    assert.notEqual(bad.code, 0, bad.out);
    assert.match(bad.err + bad.out, /unknown model "(gpt-9|claude-haiku-9)" for the judge — one of: .*claude-haiku-5-5/);
  }
  await assert.rejects(app.setWaitJudgeModel('gpt-9'), /unknown model "gpt-9"/);
  assert.equal(await app.waitJudgeModel(), 'claude-opus-5-6', 'a refused model changes nothing');
  await app.setWaitJudgeModel('claude-haiku-5-5');
});

test('2. « il m’attendait » on a workspace with no wait opens one and counts one miss', async () => {
  const ws = await workspace('Devis toiture');
  await humanTurn(ws, 'Which supplier? [[DONE]]');
  assert.equal(waits.wordsWaitOf(ws), undefined, 'the judge saw no wait');
  const before = (await report())['7'];
  const r = await cli(['wait', 'missed', ws]);
  assert.equal(r.code, 0, r.err || r.out);
  assert.equal(waits.wordsWaitOf(ws)?.kind, 'words', 'listed');
  assert.ok((await cli(['wait', 'list'])).out.includes(ws));
  const after = (await report())['7'];
  assert.equal(after.missed, before.missed + 1);
  assert.equal(after.opened, before.opened, 'a wait the judge did not open');
  const listed = await app.markMissedWait(ws);
  assert.equal(listed.ok, false, 'not offered on a listed workspace');
  assert.match(listed.error!, /already in « T'attend »/);
  // « rien à faire » on it is not a wrong alert of the judge
  await app.settleHumanWait(waits.wordsWaitOf(ws)!.id, 'dismissed');
  assert.equal((await report())['7'].nothingToDo, after.nothingToDo);
});

test('3. the report gives, per period, turns judged, waits opened, unsure, misses, « rien à faire », failed calls and the model', async () => {
  const before = await report();
  const attend = await workspace('Commande de stock');
  const doubt = await workspace('Note de service');
  const done = await workspace('Rapport hebdo');
  const failed = await workspace('Planning atelier');
  await humanTurn(attend, 'Which supplier? [[ATTEND:Choisir le fournisseur]]');
  await until(() => !!waits.wordsWaitOf(attend), 'the wait');
  await humanTurn(doubt, 'Let me know. [[DOUBT:Relire la note]]');
  await until(() => !!waits.wordsWaitOf(doubt), 'the unsure wait');
  await humanTurn(done, 'All done. [[DONE]]');
  await humanTurn(failed, 'Broken [[FAIL]]');
  await app.settleHumanWait(waits.wordsWaitOf(attend)!.id, 'dismissed');
  await app.markMissedWait(done);
  const after = await report();
  for (const w of ['7', '30', '90'] as const) {
    const delta = (k: keyof ByModel): number => after[w][k] - (before[w] ?? ZERO)[k];
    assert.deepEqual(
      { judged: delta('judged'), opened: delta('opened'), unsure: delta('unsure'), missed: delta('missed'), nothingToDo: delta('nothingToDo'), failed: delta('failed') },
      { judged: 3, opened: 2, unsure: 1, missed: 1, nothingToDo: 1, failed: 1 },
      `${w} days`,
    );
    const [was, is] = [before[w].models['claude-haiku-5-5'] ?? NONE, after[w].models['claude-haiku-5-5']];
    assert.deepEqual(
      Object.fromEntries((Object.keys(NONE) as (keyof ByModel)[]).map((k) => [k, is[k] - was[k]])),
      { judged: 3, opened: 2, unsure: 1, missed: 1, nothingToDo: 1, failed: 1 },
      'all of them are the model’s',
    );
  }
  assert.ok(after['7'].models['claude-sonnet-5-6'] && after['7'].models['claude-opus-5-6'], 'the earlier models stay told apart');
  const text = await cli(['feature', 'report', '--feature', 'waiting-list']);
  assert.match(text.out, /7d: \d+ turn\(s\) judged, \d+ wait\(s\) opened, \d+ unsure, \d+ missed, \d+ « rien à faire », \d+ failed call\(s\), \d+ missed not on the model/);
  assert.match(text.out, /claude-haiku-5-5: \d+ judged, \d+ opened, \d+ unsure, \d+ missed, \d+ « rien à faire », \d+ failed/);
});

test('4. the figures hold no message text and no line', async () => {
  const ws = await workspace('Devis toiture');
  await humanTurn(ws, 'Which supplier? [[ATTEND:Choisir le fournisseur]]', 'envoie la suite');
  // positive control: the files read here do hold what the figures are made of
  const files = fs.readdirSync(process.env.ORCHESTRA_HOME!).filter((f) => f.startsWith('feature-'));
  assert.ok(files.includes('feature-usage.sqlite'));
  const stored = files.map((f) => fs.readFileSync(path.join(process.env.ORCHESTRA_HOME!, f)).toString('utf8')).join('\n');
  const printed = (await cli(['feature', 'report'])).out + (await cli(['feature', 'report', '--json'])).out;
  assert.ok(stored.includes('claude-haiku-5-5') && stored.includes('nothing-to-do'), 'the figures are in the bytes read');
  for (const word of PRIVATE_WORDS) {
    assert.ok(!stored.includes(word), `the figures file holds « ${word} »`);
    assert.ok(!printed.includes(word), `the report prints « ${word} »`);
  }
});

test('5. must fail: a miss counted twice for one turn', async () => {
  const ws = await workspace('Accès au dépôt');
  await humanTurn(ws, 'Granted? [[DONE]]');
  const before = (await report())['7'];
  const [a, b] = await Promise.all([app.markMissedWait(ws), app.markMissedWait(ws)]);
  assert.deepEqual([a.counted, b.counted].sort(), [false, true], 'two clicks at once: one miss');
  await app.settleHumanWait(waits.wordsWaitOf(ws)!.id, 'dismissed');
  const again = await cli(['wait', 'missed', ws]);
  assert.equal(again.code, 0, again.err || again.out);
  assert.ok(waits.wordsWaitOf(ws), 'it is listed again');
  const same = (await report())['7'];
  assert.equal(same.missed, before.missed + 1, 'the same turn is never counted twice');
  assert.equal(same.opened, before.opened);
  assert.equal(same.nothingToDo, before.nothingToDo);
  const disk = JSON.parse(fs.readFileSync(path.join(root, 'orchestra', 'store.json'), 'utf8'));
  const row = disk.workspaces.find((w: { id: string }) => w.id === ws);
  assert.ok(row.lastTurnEndAt && row.missCountedTurn === row.lastTurnEndAt, 'the counted turn survives a restart');
  // the judge saw this turn's wait: closing it by mistake and listing it again is not a miss
  await app.settleHumanWait(waits.wordsWaitOf(ws)!.id, 'dismissed');
  await humanTurn(ws, 'May I push? [[ATTEND:Valider le push]]');
  await until(() => !!waits.wordsWaitOf(ws), 'the judged wait');
  await app.settleHumanWait(waits.wordsWaitOf(ws)!.id, 'dismissed');
  const mine = (await report())['7'];
  assert.equal((await app.markMissedWait(ws)).counted, true);
  const listedOnce = (await report())['7'];
  assert.deepEqual([listedOnce.missed, listedOnce.missedNotModel], [mine.missed, mine.missedNotModel + 1], 'the judge had listed it: not its miss');
  await app.settleHumanWait(waits.wordsWaitOf(ws)!.id, 'dismissed');
  assert.equal((await app.markMissedWait(ws)).counted, false, 'once for this turn too');
  assert.equal((await report())['7'].missedNotModel, listedOnce.missedNotModel);
  // a NEW turn may be missed again
  await app.settleHumanWait(waits.wordsWaitOf(ws)!.id, 'dismissed');
  await humanTurn(ws, 'Still there. [[DONE]]');
  assert.equal((await app.markMissedWait(ws)).counted, true);
  assert.equal((await report())['7'].missed, before.missed + 2);
});

test('6. a turn no model read counts one miss apart from the model’s, and a verdict under way is waited for', async () => {
  const before = (await report())['7'];
  const excluded = await workspace('Journal privé');
  await (apiHandlers as unknown as { setJudgingExcluded(id: string, x: boolean): Promise<void> }).setJudgingExcluded(excluded, true);
  says.set(excluded, ['Which one?']);
  await app.agentSdkSend(excluded, 'go on');
  await until(() => !!store.getWorkspace(excluded)?.lastTurnEndAt, 'the turn end');
  const unread = await app.markMissedWait(excluded);
  assert.deepEqual([unread.ok, unread.counted], [true, true], 'listed and counted');
  assert.ok(waits.wordsWaitOf(excluded), 'the wait is opened');
  const broken = await workspace('Relance facture');
  await humanTurn(broken, 'Broken [[FAIL]]');
  assert.equal((await app.markMissedWait(broken)).counted, true, 'a failed call: still one miss');
  const apart = (await report())['7'];
  assert.deepEqual([apart.missed, apart.missedNotModel], [before.missed, before.missedNotModel + 2], 'neither is the model’s');

  // « il m’attendait » while the verdict is still being computed
  const slow = await workspace('Envoi client');
  const asked = calls().length;
  says.set(slow, ['Reply SEND OK. [[GATE]] [[ATTEND:Valider l’envoi]]']);
  await app.agentSdkSend(slow, 'go on');
  await until(() => calls().length > asked, 'the slow judgement started');
  let answered = false;
  const click = app.markMissedWait(slow).finally(() => { answered = true; });
  await sleep(300);
  assert.equal(answered, false, 'it waits for the verdict');
  fs.writeFileSync(path.join(root, 'release'), '');
  const r = await click;
  assert.equal(r.ok, false, 'the judge listed it: nothing to add');
  assert.equal(waits.wordsWaitOf(slow)!.line, 'Valider l’envoi');
  assert.equal((await report())['7'].missed, before.missed);

  // a built-in command is no turn: the judged turn before it can still be missed
  const cmd = await workspace('Suivi chantier');
  await humanTurn(cmd, 'Shall we? [[DONE]]');
  says.set(cmd, ['compacted']);
  await app.agentSdkSend(cmd, '/compact');
  await until(() => says.get(cmd)!.length === 0, 'the command’s result');
  await sleep(300);
  assert.equal((await app.markMissedWait(cmd)).counted, true);
  assert.equal((await report())['7'].missed, before.missed + 1, 'still the judged turn: the model’s miss');
});

test('7. must fail: « rien à faire » on a wait the human opened counted as the judge’s wrong alert', async () => {
  const ws = await workspace('Sauvegarde nuit');
  await humanTurn(ws, 'All done. [[DONE]]');
  await app.markMissedWait(ws);
  const id = waits.wordsWaitOf(ws)!.id;
  const before = (await report())['7'];
  // a turn the human did not start (a background job ended) is judged « attend » on the same wait
  await judgeHost.onTurnEnded(ws, { agentMessage: 'The job failed. [[ATTEND:Relancer la sauvegarde]]', superseded: false, answerQueued: false });
  assert.equal(waits.wordsWaitOf(ws)?.line, 'Relancer la sauvegarde', 'the judge updated the wait');
  assert.equal(waits.wordsWaitOf(ws)!.id, id);
  await app.settleHumanWait(id, 'dismissed');
  const after = (await report())['7'];
  assert.deepEqual([after.nothingToDo, after.opened], [before.nothingToDo, before.opened]);
});
