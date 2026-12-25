// #1156 — what a Boucle member's shell commands cost, wired as the product wires it: `sdkSend` → the REAL session queue and `consume` loop (only the SDK's `query` is replaced, it plays the CLI's own messages) → the recorder →
// the run's commands.jsonl → the REAL `fanout audit` verb. Run by member-commands-criteria.test.ts under scripts/.r2-register.mjs. All names and commands are invented (public repo).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdcost-'));
for (const k of Object.keys(process.env)) if (k.startsWith('ORCHESTRA_')) delete process.env[k];
delete process.env.CLAUDE_CONFIG_DIR;
const HOME = path.join(root, '.orchestra');
process.env.ORCHESTRA_HOME = HOME;
process.env.HOME = root;
process.env.XDG_RUNTIME_DIR = root;
process.env.DOCKER_HOST = 'unix:///nonexistent-docker.sock';
fs.mkdirSync(HOME, { recursive: true });

const { initPlatform } = await import('./platform/index.ts');
const shown: Array<{ ws: string; type: string; toolUseId?: string }> = [];
initPlatform({
  kind: 'headless-cmdcost-test', broadcast: (channel: string, ...args: unknown[]) => { if (channel === 'agent:event') shown.push({ ws: args[0] as string, ...(args[1] as { type: string }) }); }, broadcastPtyData: () => true, canBroadcast: () => false, isFocused: () => false, notify: () => {},
  openExternal: () => {}, showItemInFolder: () => {}, openPath: () => {}, openAccountLoginUrl: () => {}, closeAccountLogin: () => {},
  getUserDataDir: () => root, getLogsDir: () => `${root}/logs`, getAppVersion: () => '0.0.0-test', getAppMetrics: () => [],
  isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s, 'utf8'), decryptString: (b: Buffer) => b.toString('utf8'),
} as never);
const { initLogger } = await import('./logger.ts');
initLogger();
const LOG = path.join(HOME, 'logs', 'orchestra.log');
const { store } = await import('./store.ts');
await (store as unknown as { load?: () => Promise<void> }).load?.();
const sdk = await import('./agent-sdk.ts');
const recorder = await import('./member-commands.ts');
const { newState, stateFile, writeStateAtomic, applyTicketPatch } = await import('../shared/fanout-state.ts');
const { commandsFile, readCommands } = await import('../shared/fanout-commands.ts');
const { runAudit } = await import('../cli/fanout-audit.ts');

// ---------- the fake CLI: each prompt plays the next script of its workspace ----------
type Step = Record<string, unknown> | { wait: number };
const scripts = new Map<string, Step[][]>();
const cwdToWs = new Map<string, string>();
const ended = new Map<string, number>();
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
sdk.__setQueryFactoryForTests((({ prompt, options }: { prompt: AsyncIterable<unknown>; options?: { cwd?: string } }) => {
  const ws = cwdToWs.get(options?.cwd ?? '') ?? '?';
  const out: unknown[] = [{ type: 'system', subtype: 'init', session_id: `s-${ws}`, tools: [], slash_commands: [] }];
  let notify: (() => void) | null = null, closed = false;
  const wake = (): void => { notify?.(); notify = null; };
  const push = (m: unknown): void => { out.push(m); wake(); };
  void (async () => {
    for await (const _ of prompt) {
      for (const step of scripts.get(ws)?.shift() ?? []) {
        if ('wait' in step) await sleep(step.wait as number);
        else push({ session_id: `s-${ws}`, ...step });
      }
      push({ type: 'result', subtype: 'success', session_id: `s-${ws}`, is_error: false, num_turns: 1, duration_ms: 1, total_cost_usd: 0, result: 'done' });
    }
    closed = true; wake(); // stdin ended: the CLI exits
  })().catch(() => {});
  return {
    async *[Symbol.asyncIterator]() {
      while (!closed) {
        while (out.length) yield out.shift();
        await new Promise<void>((r) => { notify = r; });
      }
    },
    close: () => { closed = true; notify?.(); },
    interrupt: async () => {}, request: async () => ({ subtype: 'success' }), setModel: async () => {}, setPermissionMode: async () => {}, applyFlagSettings: async () => {},
    mcpServerStatus: async () => [], supportedCommands: async () => [], supportedModels: async () => [], getContextUsage: async () => { await new Promise(() => {}); },
  };
}) as never);

let n = 0;
const call = (command: string, extra: Record<string, unknown> = {}): { id: string; use: Step } => {
  const id = `toolu_${++n}`;
  return { id, use: { type: 'assistant', uuid: `u-${n}`, parent_tool_use_id: null, message: { id: `m-${n}`, role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command, ...extra } }] } } };
};
const answer = (id: string, content = 'ok', isError = false): Step => ({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } });
const ran = (command: string, ms: number, content = 'ok', isError = false): Step[] => { const c = call(command); return [c.use, { wait: ms }, answer(c.id, content, isError)]; };

async function workspace(id: string, extra: Record<string, unknown>): Promise<string> {
  const dir = path.join(root, 'trees', id);
  fs.mkdirSync(dir, { recursive: true });
  cwdToWs.set(dir, id);
  await store.upsertWorkspace({ id, name: id, branch: id, kind: 'scratch', repoPath: '', worktreePath: dir, status: 'idle', createdAt: Date.now(), hasInput: false, ...extra } as never);
  return id;
}
/** A loop run: the no-agent coordinator, one ticket with its implementer and its reviewer. */
async function loopRun(run: string, members: { implementer: string; reviewer: string }): Promise<void> {
  await workspace(run, { noAgent: true });
  for (const ws of Object.values(members)) await workspace(ws, { parentId: run });
  const now = new Date().toISOString();
  let state = applyTicketPatch(newState(run, { repo: 'acme/app', now }), '7', { implementer: members.implementer, status: 'started' }, now);
  state = { ...state, tickets: { ...state.tickets, 7: { ...state.tickets['7'], review: { reviewer: { id: members.reviewer, name: 'rev-7', at: now }, head: null, base: null, briefs: [] } } } };
  fs.mkdirSync(path.dirname(stateFile(HOME, run)), { recursive: true });
  writeStateAtomic(stateFile(HOME, run), state);
  fs.writeFileSync(path.join(path.dirname(stateFile(HOME, run)), 'events.jsonl'), `${JSON.stringify({ kind: 'start', ticket: '7', reason: 'first-start', ts: now, pass: 1, step: 'start' })}\n`);
}
async function turn(ws: string, steps: Step[]): Promise<void> {
  const before = shown.filter((e) => e.ws === ws && e.type === 'turn-end').length;
  scripts.set(ws, [...(scripts.get(ws) ?? []), steps]);
  await sdk.sdkSend(ws, 'go on');
  const end = Date.now() + 15_000;
  while (shown.filter((e) => e.ws === ws && e.type === 'turn-end').length <= before) {
    if (Date.now() > end) throw new Error(`no turn end for ${ws}`);
    await sleep(20);
  }
  await recorder.memberCommandsWritten();
}
const records = (run: string) => readCommands(commandsFile(HOME, run)) ?? [];

after(async () => {
  for (const ws of cwdToWs.values()) await sdk.sdkStop(ws).catch(() => {});
  fs.rmSync(root, { recursive: true, force: true });
});
before(() => loopRun('run-cost', { implementer: 'impl-cost', reviewer: 'rev-cost' }));

test('1. start, duration and class of the commands of an implementer and of a reviewer', async () => {
  const t0 = Date.now();
  await turn('impl-cost', [...ran('pnpm run build', 60), ...ran('git status', 5)]);
  await turn('rev-cost', ran('node --test src/invented.test.ts', 40));
  const got = records('run-cost');
  assert.deepEqual(got.map((r) => [r.ws, r.role, r.ticket, r.cls, r.exit]), [['impl-cost', 'implementer', '7', 'build', 'ok'], ['impl-cost', 'implementer', '7', 'other', 'ok'], ['rev-cost', 'reviewer', '7', 'tests', 'ok']]);
  assert.ok(got[0].ms! >= 55 && got[0].ms! < 5000, `build took ${got[0].ms} ms`);
  assert.ok(got.every((r) => Date.parse(r.at) >= t0 && Date.parse(r.at) <= Date.now()));
  const audit = runAudit(['run-cost'], { env: process.env, now: () => new Date().toISOString() } as never);
  assert.match(audit.stdout, /commands: tests and checks 0\.0 min, waiting 0\.0 min/);
  assert.match(audit.stdout, /longest +tests 0\.0 min \(reviewer\) \| build 0\.0 min \(implementer\)/);
});

test('1b. a workspace outside a loop run, and a loop workspace that is no member of a ticket, are not recorded', async () => {
  await workspace('loner', {});
  await turn('loner', ran('pnpm test', 5));
  await workspace('planner', { parentId: 'run-cost' });
  const before = records('run-cost').length;
  await turn('planner', ran('pnpm test', 5));
  assert.equal(records('run-cost').length, before);
  assert.equal(fs.existsSync(commandsFile(HOME, 'loner')), false);
});

test('3 / 8. the command text is in no file of the store: only class, duration and exit state', async () => {
  await turn('impl-cost', [...ran('npx tsc --noEmit -p SECRET-MARKER-one', 5, 'SECRET-MARKER-two'), ...ran('echo SECRET-MARKER-three', 5, 'Exit code 1\nSECRET-MARKER-four', true)]);
  const raw = fs.readFileSync(commandsFile(HOME, 'run-cost'), 'utf8');
  for (const line of raw.trim().split('\n')) assert.deepEqual(Object.keys(JSON.parse(line)).sort(), ['at', 'cls', 'exit', 'id', 'ms', 'role', 'ticket', 'ws']);
  let found = '';
  try { found = execFileSync('grep', ['-rl', 'SECRET-MARKER', path.join(HOME, 'fanout')], { encoding: 'utf8' }); } catch (e) { assert.equal((e as { status: number }).status, 1); }
  assert.equal(found, '');
});

test('4. a failed, an interrupted, a background and a never-answered command all end closed', async () => {
  await loopRun('run-ends', { implementer: 'impl-ends', reviewer: 'rev-ends' });
  const failed = call('pnpm test'), cut = call('sleep 600'), bg = call('pnpm run build', { run_in_background: true }), lost = call('cargo build', { run_in_background: true }), open = call('npx playwright test');
  await turn('impl-ends', [
    failed.use, { wait: 5 }, answer(failed.id, 'Exit code 1', true),
    cut.use, { wait: 5 }, answer(cut.id, '[Request interrupted by user for tool use]', true),
    bg.use, { type: 'system', subtype: 'task_started', task_id: 'k1', tool_use_id: bg.id, description: 'x' }, answer(bg.id, 'Command running in background with ID: k1.'),
    lost.use, { type: 'system', subtype: 'task_started', task_id: 'k2', tool_use_id: lost.id, description: 'x' }, answer(lost.id, 'Command running in background with ID: k2.'),
    { wait: 40 }, { type: 'system', subtype: 'task_notification', task_id: 'k1', tool_use_id: bg.id, status: 'completed', summary: 'x', output_file: 'x' },
    open.use, // no result ever comes
  ]);
  await sdk.sdkStop('impl-ends');
  const end = Date.now() + 10_000;
  while (records('run-ends').length < 5 && Date.now() < end) { await sleep(25); await recorder.memberCommandsWritten(); }
  const got = records('run-ends');
  assert.deepEqual(got.map((r) => [r.cls, r.exit, r.ms === null, !!r.bg]), [['tests', 'failed', false, false], ['wait', 'interrupted', false, false], ['build', 'ok', false, true], ['build', 'background', true, true], ['rig', 'unfinished', true, false]]);
  assert.ok(got[2].ms! >= 35, `the background build took ${got[2].ms} ms`);
  const audit = runAudit(['run-ends'], { env: process.env, now: () => new Date().toISOString() } as never).stdout;
  assert.match(audit, /not timed +(1 background, 1 unfinished|1 unfinished, 1 background)/);
});

test('7. a write that blocks holds nothing back, and a write that fails fails no command', async () => {
  await loopRun('run-slow', { implementer: 'impl-slow', reviewer: 'rev-slow' });
  const file = commandsFile(HOME, 'run-slow');
  execFileSync('mkfifo', [file]); // appending to it blocks until someone reads
  const c = call('pnpm test');
  const t0 = Date.now();
  scripts.set('impl-slow', [[c.use, answer(c.id)]]);
  await sdk.sdkSend('impl-slow', 'go on');
  while (!shown.some((e) => e.ws === 'impl-slow' && e.type === 'turn-end')) { assert.ok(Date.now() - t0 < 10_000, 'the turn waited for the record'); await sleep(10); }
  assert.ok(shown.some((e) => e.ws === 'impl-slow' && e.type === 'tool-result' && e.toolUseId === c.id), 'the result reached the view while the record was still blocked');
  const read = await fs.promises.readFile(file, 'utf8'); // the write goes through once read
  assert.equal(JSON.parse(read.trim()).cls, 'tests');
  await recorder.memberCommandsWritten();
  fs.rmSync(file);
  fs.mkdirSync(file); // now every append fails
  await turn('impl-slow', ran('pnpm test', 5));
  assert.ok(shown.filter((e) => e.ws === 'impl-slow' && e.type === 'tool-result').length === 2);
  assert.match(fs.readFileSync(LOG, 'utf8'), /member commands: not recorded for impl-slow/);
});
