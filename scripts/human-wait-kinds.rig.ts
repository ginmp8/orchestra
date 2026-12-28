// #1136 — the flow wired as the product wires it: the REAL session queue and `canUseTool` bridge (only the SDK's `query` is replaced), the REAL
// hooks socket and `orchestra` CLI for a gate, the REAL gate watcher, the REAL wait sources, the REAL phone route. Run by
// src/main/human-waits-criteria.test.ts under scripts/.r2-register.mjs. All names, ids and messages are invented (public repo).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Set = a second daemon over the same home, for the restart arm of test 11.
const restarted = process.env.WAITS_RIG_RESTART;
const root = restarted ?? fs.mkdtempSync(path.join(os.tmpdir(), 'human-waits-'));
for (const k of Object.keys(process.env)) if (k.startsWith('ORCHESTRA_')) delete process.env[k];
process.env.ORCHESTRA_HOME = path.join(root, '.orchestra');
process.env.HOME = root;
process.env.XDG_RUNTIME_DIR = root; // the hooks socket stays in the scratch dir
process.env.DOCKER_HOST = 'unix:///nonexistent-docker.sock';
fs.mkdirSync(process.env.ORCHESTRA_HOME, { recursive: true });
// The judge's model (#1135): a `claude` that counts its calls and always answers « attend ».
const bin = path.join(root, 'bin');
const CALLS = path.join(root, 'judge-calls');
fs.mkdirSync(bin, { recursive: true });
fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}
if (process.argv.includes('--version')) { console.log('2.1.355 (Claude Code)'); process.exit(0); }
process.stdin.resume();
process.stdin.on('end', () => {
  require('fs').appendFileSync(${JSON.stringify(CALLS)}, '.');
  console.log(JSON.stringify({ is_error: false, result: '', structured_output: { verdict: 'attend', sure: true, line: 'Dire quoi faire' } }));
});
`, { mode: 0o755 });
process.env.PATH = `${bin}:${process.env.PATH}`;
const judgeCalls = (): number => (fs.existsSync(CALLS) ? fs.readFileSync(CALLS, 'utf8').length : 0);

const { initPlatform } = await import('../src/main/platform/index.ts');
let focused = false;
initPlatform({
  kind: 'headless-human-waits-test', broadcast: () => {}, broadcastPtyData: () => true, canBroadcast: () => false, isFocused: () => focused, notify: () => {},
  openExternal: () => {}, showItemInFolder: () => {}, openPath: () => {}, openAccountLoginUrl: () => {}, closeAccountLogin: () => {},
  getUserDataDir: () => root, getLogsDir: () => `${root}/logs`, getAppVersion: () => '0.0.0-test', getAppMetrics: () => [],
  isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8'), decryptString: (b: Buffer) => b.toString('utf8'),
} as never);
const { store } = await import('../src/main/store.ts');
await (store as unknown as { load?: () => Promise<void> }).load?.();
const sdk = await import('../src/main/agent-sdk.ts');
const hooks = await import('../src/main/hooks-server.ts');
const bus = await import('../src/main/bus.ts');
const gates = await import('../src/main/human-gates.ts');
const waits = await import('../src/main/human-waits.ts');
const sources = await import('../src/main/human-wait-sources.ts');
const wiring = await import('../src/main/human-wait-host.ts');
const judgeHost = await import('../src/main/wait-judge-host.ts');
const { mobileRpcHandlers } = await import('../src/main/acces-mobile-routes.ts');
const { markWorkspaceSeen } = await import('../src/main/mark-seen.ts');
const { registerSessionKey } = await import('../src/main/session-identity-host.ts');
const { withWaitGlyph } = await import('../src/renderer/sidebar-tree.ts');
const { statusGlyphTitle } = await import('../src/renderer/status-glyph-title.ts');
const hostClients = await import('../src/main/host-clients.ts');

if (restarted) {
  wiring.startProductionHumanWaitSources();
  console.log(JSON.stringify(waits.listHumanWaits().map((w) => [w.workspaceId, w.kind])));
  process.exit(0);
}

// ---------- the fake SDK: the CLI side of a session ----------

type CanUseTool = (name: string, input: Record<string, unknown>, o: { toolUseID: string; requestId: string; signal: AbortSignal }) => Promise<{ behavior: string }>;
const canUseTools = new Map<string, CanUseTool>();
type OnElicitation = (request: Record<string, unknown>, o: { requestId: string; signal: AbortSignal }) => Promise<unknown>;
const elicitations = new Map<string, OnElicitation>();
/** A message the CLI sends on its own, outside any turn we asked for. */
const pushes = new Map<string, (m: unknown) => void>();
const cwdToWs = new Map<string, string>();
/** How the next turns of a workspace end; absent = the turn stays running until `end(ws, …)`. */
const running = new Map<string, (end: string) => void>();
/** Workspaces whose CLI sends `init` only after its first prompt, as a fresh one does: an opening task is still owed then. */
const lateInit = new Set<string>();
let turns = 0;

sdk.__setQueryFactoryForTests((({ prompt, options }: { prompt: AsyncIterable<unknown>; options?: { cwd?: string; canUseTool?: CanUseTool } }) => {
  const ws = cwdToWs.get(options?.cwd ?? '') ?? '?';
  if (options?.canUseTool) canUseTools.set(ws, options.canUseTool);
  if ((options as { onElicitation?: OnElicitation }).onElicitation) elicitations.set(ws, (options as { onElicitation: OnElicitation }).onElicitation);
  const out: unknown[] = [];
  let notify: (() => void) | null = null;
  const push = (m: unknown): void => { out.push(m); notify?.(); notify = null; };
  let closed = false;
  const result = (extra: Record<string, unknown>): void =>
    push({ type: 'result', subtype: 'success', session_id: `s-${ws}`, is_error: false, num_turns: 1, duration_ms: 1, total_cost_usd: 0, result: '', ...extra });
  const end = (how: string): void => {
    if (how === 'ok') result({ result: 'done' });
    else if (how === 'refused') result({ is_error: true, api_error_status: 400, result: 'API Error: 400 invalid request' });
    else if (how === 'max-turns') result({ subtype: 'error_max_turns', is_error: true });
    else if (how === 'usage-limit') {
      push({ type: 'rate_limit_event', session_id: `s-${ws}`, rate_limit_info: { status: 'rejected', resetsAt: Math.ceil(Date.now() / 1000) + 3600 } });
      result({ is_error: true, api_error_status: 429, result: 'Usage limit reached' });
    }
  };
  pushes.set(ws, push);
  const init = (): void => push({ type: 'system', subtype: 'init', session_id: `s-${ws}`, tools: [], slash_commands: [] });
  if (!lateInit.has(ws)) init();
  void (async () => {
    for await (const _m of prompt) {
      if (lateInit.delete(ws)) init();
      turns++;
      running.set(ws, end);
    }
  })().catch(() => {});
  return {
    async *[Symbol.asyncIterator]() {
      while (!closed) {
        while (out.length) yield out.shift();
        await new Promise<void>((r) => { notify = r; });
      }
    },
    close: () => { setTimeout(() => { closed = true; notify?.(); }, 100); }, // what the CLI already wrote is still read
    // As the CLI does: an interrupted turn ends on an error result.
    // The real CLI answers the interrupt FIRST, then sends the cut turn's error result.
    interrupt: async () => { if (running.delete(ws)) setTimeout(() => result({ subtype: 'error_during_execution', is_error: true }), 10); },
    request: async () => ({ subtype: 'success' }),
    setModel: async () => {}, setPermissionMode: async () => {}, applyFlagSettings: async () => {},
    mcpServerStatus: async () => [], supportedCommands: async () => [], supportedModels: async () => [],
    getContextUsage: async () => { await new Promise(() => {}); },
  };
}) as never);

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async (pred: () => boolean, what: string, ms = 15_000): Promise<void> => {
  const stop = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > stop) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
};

// ---------- the world ----------

interface Ws { id: string; key: string }
let n = 0;
async function workspace(extra: Record<string, unknown> = {}): Promise<Ws> {
  const id = `ws-w-${++n}`;
  const dir = path.join(root, 'trees', id);
  fs.mkdirSync(dir, { recursive: true });
  cwdToWs.set(dir, id);
  await store.upsertWorkspace({ id, name: id, branch: id, kind: 'scratch', repoPath: '', worktreePath: dir, status: 'idle', createdAt: Date.now(), hasInput: false, sdkPermissionMode: 'default', ...extra } as never);
  const key = `key-${id}`;
  registerSessionKey(id, key);
  return { id, key };
}
/** A turn is running in `ws`'s session. */
async function turn(ws: Ws, text = 'go on'): Promise<void> {
  const before = turns;
  running.delete(ws.id);
  await sdk.sdkSend(ws.id, text, undefined, undefined, undefined, false, false, 'human');
  await until(() => turns > before && running.has(ws.id) && canUseTools.has(ws.id), `a turn of ${ws.id}`);
}
const end = async (ws: Ws, how: string): Promise<void> => {
  running.get(ws.id)!(how);
  running.delete(ws.id);
  await sleep(150);
};
const rows = (ws?: Ws) => waits.listHumanWaits().filter((w) => !ws || w.workspaceId === ws.id);
const kinds = (ws: Ws): string[] => rows(ws).map((w) => w.kind);
const record = (ws: Ws) => store.getWorkspace(ws.id)!;

let req = 0;
let said = 0;
/** A main-thread message (`parent` null) or a background sub-agent's. */
const says = async (ws: Ws, parent: string | null): Promise<void> => {
  pushes.get(ws.id)!({ type: 'assistant', session_id: `s-${ws.id}`, uuid: `a-${++said}`, parent_tool_use_id: parent, message: { id: `m-${said}`, role: 'assistant', content: [{ type: 'text', text: 'still working' }] } });
  await sleep(100);
};
/** The CLI starts a turn by itself (a task notification) while a background sub-agent was the last to speak. */
async function cliTurnAfterSubagent(ws: Ws): Promise<void> {
  await says(ws, 'toolu_background');
  await says(ws, null);
}

/** The CLI asks: the call stays parked until someone answers, as in a real session. */
function ask(ws: Ws, name = 'AskUserQuestion', input: Record<string, unknown> = { questions: [{ question: 'Which branch?', header: 'Branch', options: [{ label: 'main' }, { label: 'dev' }] }] }): { requestId: string; signal: AbortController } {
  const requestId = `req-${++req}`;
  const signal = new AbortController();
  void canUseTools.get(ws.id)!(name, input, { toolUseID: `tu-${req}`, requestId, signal: signal.signal });
  return { requestId, signal };
}

const cli = (ws: Ws, argv: string[]): Promise<{ code: number; out: string; err: string }> =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', '--input-type=module', '-e', "const { runCli } = await import('./src/cli/index.ts'); await runCli(process.argv.slice(1));", '--', ...argv], {
      cwd: ROOT,
      env: { PATH: process.env.PATH, HOME: root, ORCHESTRA_HOME: process.env.ORCHESTRA_HOME, XDG_RUNTIME_DIR: root, ORCHESTRA_SOCK: hooks.getHookSocketPath()!, ORCHESTRA_WS_ID: ws.id, ORCHESTRA_SESSION_KEY: ws.key, ORCHESTRA_NO_AUTOSTART: '1' },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code: code ?? -1, out, err }));
  });

before(async () => {
  bus.initBus();
  wiring.startProductionHumanWaitSources();
  await store.setWaitJudgeEnabled(true); // on, so « no model call » is a real reading
  judgeHost.startWaitJudgeHost();
  gates.startHumanGatesWatcher();
  gates.reconcileHumanGates();
  await hooks.startHooksServer();
});

after(async () => {
  gates.stopHumanGatesWatcher();
  judgeHost.stopWaitJudgeHost();
  sources.stopHumanWaitSources();
  hooks.stopHooksServer();
  bus.closeBus();
  fs.rmSync(root, { recursive: true, force: true });
});

test('1. a formal question and a permission request open a row, for a spawned agent too, with no model call', async () => {
  const lead = await workspace();
  const child = await workspace({ parentId: lead.id });
  await turn(child);
  ask(child);
  ask(child, 'Bash', { command: 'make publish' });
  await until(() => rows(child).length === 2, 'both rows');
  assert.deepEqual(rows(child).map((w) => [w.kind, w.line, w.sure]), [['formal-question', 'Which branch?', true], ['permission', 'Autoriser Bash : make publish', true]]);
  assert.equal(judgeCalls(), 0, 'no model call');
});

test('2. a gate addressed to the human has a row on the asking workspace, where it is answered as today', async () => {
  const lead = await workspace();
  const opened = await cli(lead, ['gate', 'open', '--to', 'human', 'Publish the draft today?']);
  assert.equal(opened.code, 0, opened.err || opened.out);
  await until(() => rows(lead).length === 1, 'the gate row');
  assert.deepEqual([rows(lead)[0].kind, rows(lead)[0].line], ['gate', 'Publish the draft today?']);
  const [gate] = gates.readHumanGates().filter((g) => g.askedByWorkspaceId === lead.id);
  assert.equal(gates.resolveHumanGate(gate.id, 'yes').ok, true); // the inline row's answer
  assert.deepEqual(rows(lead), []);
});

test('3. a turn stopped on an error or its turn limit opens a row with no model call; a usage limit that resumes by itself opens none', async () => {
  const failed = await workspace();
  await turn(failed);
  await end(failed, 'refused');
  await until(() => rows(failed).length === 1, 'the error row');
  assert.deepEqual([rows(failed)[0].kind, rows(failed)[0].line], ['stopped', "Relancer : le tour s'est arrêté sur une erreur"]);

  const limit = await workspace();
  await turn(limit);
  await end(limit, 'max-turns');
  await until(() => rows(limit).length === 1, 'the turn-limit row');
  assert.match(rows(limit)[0].line, /limite d'étapes/);

  const quota = await workspace();
  await turn(quota);
  await end(quota, 'usage-limit');
  await until(() => record(quota).lastStopReason === 'usage_limit', 'the usage-limit stop');
  assert.deepEqual(rows(quota), []);

  const child = await workspace({ parentId: failed.id });
  await turn(child);
  await end(child, 'refused');
  assert.deepEqual(rows(child), [], "a spawned agent's stop is its parent's");

  // An opening task refused on its first turn with nobody waiting on it: the app stops that session itself, the row still opens.
  const owed = await workspace({ lastTask: 'do the thing' });
  lateInit.add(owed.id);
  await turn(owed, 'do the thing');
  await end(owed, 'refused');
  assert.equal(record(owed).sdkStartErrors?.length, 1, 'the failed-first-turn path ran');
  assert.deepEqual(kinds(owed), ['stopped']);

  const cut = await workspace();
  await turn(cut);
  await sdk.sdkStop(cut.id); // the app's own stop (restart, account move): not an error
  await sleep(150);
  assert.deepEqual(rows(cut), []);

  await cliTurnAfterSubagent(failed); // the agent goes on by itself: its stop is over
  await until(() => rows(failed).length === 0, 'the stop row gone');
  assert.equal(judgeCalls(), 0, 'no model call');
});

test('4. rows of every kind are in one list, oldest first; a question answered anywhere removes its row', async () => {
  const stopped = await workspace();
  await turn(stopped);
  await end(stopped, 'refused');
  await sleep(10);
  const gated = await workspace();
  assert.equal((await cli(gated, ['gate', 'open', '--to', 'human', 'Ship it?'])).code, 0);
  await until(() => rows(gated).length === 1, 'the gate row');
  await sleep(10);
  const desktop = await workspace();
  await turn(desktop);
  const q = ask(desktop);
  await sleep(10);
  const other = await workspace();
  await turn(other);
  const p = ask(other, 'Write', { file_path: '/x/notes.md' });
  const mine = (): string[] => rows().filter((w) => [stopped.id, gated.id, desktop.id, other.id].includes(w.workspaceId)).map((w) => w.kind);
  await until(() => mine().length === 4, 'four rows');
  assert.deepEqual(mine(), ['stopped', 'gate', 'formal-question', 'permission']);

  assert.equal(sdk.sdkAnswerAskUserQuestion(desktop.id, q.requestId, { 'Which branch?': ['dev'] }).ok, true); // desktop card, phone, Slack
  assert.equal(sdk.sdkAnswerPermission(other.id, p.requestId, 'deny').ok, true); // phone / Slack
  assert.deepEqual(mine(), ['stopped', 'gate']);
  const [gate] = gates.readHumanGates().filter((g) => g.askedByWorkspaceId === gated.id);
  assert.equal(bus.resolveGate(bus.getBus()!, gate.id, 'human', 'yes'), true); // written by another process: only the bus watcher sees it
  await until(() => rows(gated).length === 0, 'the gate row gone');

  const aborted = ask(other);
  await until(() => rows(other).length === 1, 'a new question');
  aborted.signal.abort(); // the turn is interrupted
  assert.deepEqual(rows(other), []);
});

test('5. opening a workspace clears its unread bell and leaves its wait, on the desktop and on the phone', async () => {
  const ws = await workspace();
  await turn(ws);
  ask(ws);
  await until(() => rows(ws).length === 1 && record(ws).status === 'waiting', 'the wait');
  await store.upsertWorkspace({ ...record(ws), autoUnread: true });
  await markWorkspaceSeen(ws.id); // the desktop (api-handlers `markSeen`)
  assert.equal(record(ws).autoUnread, undefined);
  assert.equal(record(ws).status, 'waiting');
  assert.deepEqual(kinds(ws), ['formal-question']);
  await store.upsertWorkspace({ ...record(ws), autoUnread: true });
  assert.deepEqual(await mobileRpcHandlers.call('/mobile/seen', { id: ws.id }), { ok: true });
  assert.equal(record(ws).autoUnread, undefined);
  assert.equal(record(ws).status, 'waiting');
  assert.deepEqual(kinds(ws), ['formal-question']);
});

test('6. a workspace with a wait shows the En attente glyph in its usual row', async () => {
  const ws = await workspace();
  await turn(ws);
  await end(ws, 'refused');
  await until(() => record(ws).openHumanWaitCount === 1, 'the count on the workspace');
  const shown = withWaitGlyph({ ...record(ws), hibernatedAt: Date.now() });
  assert.equal(shown.status, 'waiting');
  assert.equal(shown.hibernatedAt, undefined, 'asleep or not, it shows');
  assert.equal(statusGlyphTitle(shown), 'Agent is blocked on your answer');
  await turn(ws);
  await until(() => record(ws).openHumanWaitCount === undefined, 'the count cleared');
  assert.equal(withWaitGlyph(record(ws)).status, record(ws).status);
});

test('8. a workspace asking a formal question never has a second row for the words of the same turn', async () => {
  const ws = await workspace();
  await turn(ws);
  const q = ask(ws);
  await until(() => rows(ws).length === 1, 'the question row');
  assert.deepEqual(kinds(ws), ['formal-question']);
  assert.equal(sdk.sdkAnswerAskUserQuestion(ws.id, q.requestId, { 'Which branch?': ['main'] }).ok, true);
  const before = judgeCalls();
  await end(ws, 'ok');
  await sleep(600);
  assert.deepEqual([kinds(ws), judgeCalls() - before], [[], 0], 'its words are not judged');
  await turn(ws);
  await end(ws, 'ok'); // control: a turn that asked nothing formally is judged
  await until(() => rows(ws).length === 1, 'the words row');
  assert.deepEqual([kinds(ws), judgeCalls() - before], [['words'], 1]);
  assert.match(rows(ws)[0].id, /^[0-9a-f]{8}$/);

  const later = await workspace();
  await turn(later);
  const q2 = ask(later);
  await until(() => rows(later).length === 1, 'the question row');
  assert.equal(sdk.sdkAnswerAskUserQuestion(later.id, q2.requestId, { 'Which branch?': ['main'] }).ok, true);
  await end(later, 'ok');
  const judged = judgeCalls();
  await cliTurnAfterSubagent(later);
  pushes.get(later.id)!({ type: 'result', subtype: 'success', session_id: `s-${later.id}`, is_error: false, num_turns: 1, duration_ms: 1, total_cost_usd: 0, result: 'Which one do you want?' });
  await until(() => rows(later).length === 1, 'the words of a later turn');
  assert.deepEqual([kinds(later), judgeCalls() - judged], [['words'], 1]);
});

test('9. must fail: reading a workspace removes its row; a row left after its question was answered', async () => {
  const ws = await workspace();
  await turn(ws);
  const q = ask(ws);
  await until(() => rows(ws).length === 1, 'the row');
  focused = true;
  await markWorkspaceSeen(ws.id);
  await mobileRpcHandlers.call('/mobile/seen', { id: ws.id });
  sources.syncHumanWaits();
  assert.deepEqual(kinds(ws), ['formal-question'], 'reading it left the row');
  assert.equal(sdk.sdkAnswerAskUserQuestion(ws.id, q.requestId, { 'Which branch?': ['main'] }).ok, true);
  assert.deepEqual(rows(ws), [], 'answered: no row left');
});

test('10. « rien à faire » on a question still open does not bring its row back; an archived workspace waits for nothing', async () => {
  const ws = await workspace();
  await turn(ws);
  ask(ws);
  await until(() => rows(ws).length === 1, 'the row');
  assert.match(rows(ws)[0].id, /^[0-9a-f]{8}$/, '`orchestra wait list` prints 8 characters, `wait settle` takes them back');
  await waits.settleHumanWait(rows(ws)[0].id, 'dismissed');
  sources.syncHumanWaits();
  assert.deepEqual(rows(ws), []);
  ask(ws, 'Bash', { command: 'ls' });
  await until(() => rows(ws).length === 1, 'another request is a new row');
  await store.upsertWorkspace({ ...record(ws), archived: true });
  sources.syncHumanWaits();
  assert.deepEqual(rows(ws), []);
});

test('11. an MCP question parked when the daemon restarts keeps its row, and leaves no stale record behind', async () => {
  const ws = await workspace();
  await turn(ws);
  const signal = new AbortController();
  void elicitations.get(ws.id)!({ serverName: 'calendar', message: 'Which calendar?', mode: 'form', requestedSchema: { type: 'object', properties: {} } }, { requestId: 'el-1', signal: signal.signal });
  await until(() => rows(ws).length === 1, 'the row');
  await sleep(300); // persisted
  const second = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './scripts/.r2-register.mjs', 'scripts/human-wait-kinds.rig.ts'], {
    cwd: ROOT, encoding: 'utf8', timeout: 60_000, env: { ...process.env, NODE_TEST_CONTEXT: undefined, WAITS_RIG_RESTART: root },
  });
  const listed = JSON.parse(second.stdout.trim().split('\n').at(-1)!) as Array<[string, string]>;
  assert.deepEqual(listed.filter(([id]) => id === ws.id), [[ws.id, 'formal-question']], 'still listed by the new daemon');

  hostClients.noteParked(ws.id, 'elicitation:never-redelivered'); // parked before a restart, and the CLI never sent it again
  await end(ws, 'ok');
  assert.deepEqual(hostClients.parkedRequestIds(ws.id), [], 'the turn is over: nothing is parked');
});

test('12. an answer sent from the phone ends the wait in words, and its end is told to subscribers (#1141)', async () => {
  const ws = await workspace();
  await turn(ws);
  await end(ws, 'ok');
  await until(() => rows(ws).length === 1, 'the judged wait');
  assert.deepEqual(kinds(ws), ['words']);
  const ends: string[] = [];
  const off = waits.onHumanWaitsChange((c) => { if (c.type === 'settled' && c.wait.workspaceId === ws.id) ends.push(c.how); }); // what marks the Slack message
  try {
    assert.deepEqual(await mobileRpcHandlers.call('/mobile/send', { id: ws.id, text: 'Oui, vas-y' }), { ok: true });
    assert.deepEqual(rows(ws), [], 'gone from the list every surface reads');
    assert.deepEqual(ends, ['answered']);
  } finally {
    off();
  }
});

test('13. a call the bypass mode approves by itself clears the « waiting » its notification left, unless a question is open', async () => {
  const { fireNeedsInput } = await import('../src/main/activity.ts');
  const ws = await workspace({ sdkPermissionMode: 'bypassPermissions' });
  await turn(ws);
  const approve = () => canUseTools.get(ws.id)!('Bash', { command: 'ls' }, { toolUseID: 'tu-auto', requestId: 'req-auto', signal: new AbortController().signal });
  fireNeedsInput(ws.id);
  await until(() => record(ws).status === 'waiting', 'the notification');
  assert.equal((await approve()).behavior, 'allow');
  await until(() => record(ws).status === 'running', 'the row runs again');
  ask(ws);
  await until(() => record(ws).status === 'waiting', 'the question');
  assert.equal((await approve()).behavior, 'allow');
  await sleep(150);
  assert.equal(record(ws).status, 'waiting', 'a real question still waits');
});
