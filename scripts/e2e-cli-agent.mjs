// #896 (CLI 2/10, parent #890) — the `agent` noun, driven through the REAL host handlers (`apiHandlers`) and the REAL session manager
// (`agent-sdk.ts`) with a stub CLI standing in for `claude` (zero tokens). One arm per acceptance criterion (ONE arm per process — module state is global).
// The /call route + built CLI are #904's: `callAgent` below maps argv → registry entry → `apiHandlers[entry.method](target, ...args)` and journals writes exactly
// as the route's contract says; CONNECT swaps it for the built `orchestra agent …`. NOT VERIFIED here: the generated grammar, the socket route.
//
//   send_history      1  A `agent send` B → B's session takes the prompt, answers; `agent history` shows prompt + answer
//   interrupt_rewind  2  `agent interrupt` ends a running turn; `agent rewind-preview` then `agent rewind` cut the conversation as the window's rewind does
//   queue             3  parked prompts edited / moved / coalesced / removed; `agent queue-list` == the `queue-update` the window folds
//   settings          4  `agent model|effort|permission-mode` reach the live session AND the next session start
//   compact           5  `agent compact` delivers the literal `/compact [focus]` (queued behind a running turn), the CLI's boundary shows in the view
//   journal_json      6  every write verb leaves ONE journal line, reads none; every result is one JSON value; the registry names real host methods
//
// Run: node --experimental-strip-types --import ./scripts/.r2-register.mjs scripts/e2e-cli-agent.mjs <arm>
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ARM = process.argv[2] ?? 'send_history';
const ARMS = ['send_history', 'interrupt_rewind', 'queue', 'settings', 'compact', 'journal_json'];
if (!ARMS.includes(ARM)) { console.error(`unknown arm: ${ARM}`); process.exit(2); }

const tmpHome = path.join(process.env.E2E_HOME ?? path.join(os.homedir(), '.cache', 'e2e-cli-agent'), ARM);
fs.rmSync(tmpHome, { recursive: true, force: true });
fs.mkdirSync(path.join(tmpHome, '.orchestra', 'inbox'), { recursive: true });
process.env.ORCHESTRA_HOME = path.join(tmpHome, '.orchestra');
process.env.HOME = tmpHome;

const { initPlatform } = await import(`${REPO}/src/main/platform/index.ts`);
const events = []; // what the window folds: every `agent:event` broadcast
initPlatform({
  kind: 'headless-e2e-cli-agent',
  broadcast: (channel, wsId, event) => { if (channel === 'agent:event' && event) events.push({ wsId, ev: event }); },
  broadcastPtyData: () => {}, canBroadcast: () => true,
  isFocused: () => false, hasAttachedUi: () => false, notify: () => {},
  openExternal: () => {}, showItemInFolder: () => {}, openPath: () => {},
  openAccountLoginUrl: () => {}, closeAccountLogin: () => {},
  getUserDataDir: () => tmpHome, getLogsDir: () => `${tmpHome}/logs`,
  getAppVersion: () => '0.0.0-e2e-cli-agent', getAppMetrics: () => [],
  isEncryptionAvailable: () => false, encryptString: (s) => s, decryptString: (s) => s,
});

const { store } = await import(`${REPO}/src/main/store.ts`);
const sdk = await import(`${REPO}/src/main/agent-sdk.ts`);
const act = await import(`${REPO}/src/main/activity.ts`);
const { apiHandlers } = await import(`${REPO}/src/main/api-handlers.ts`);
const { AGENT_REGISTRY_ENTRIES } = await import(`${REPO}/src/shared/cli-registry-agent.ts`);
const { HOST_API_METHODS } = await import(`${REPO}/src/shared/host-api-split.ts`);

const A = 'ws-agent-A', B = 'ws-agent-B';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(pred, ms, step = 20) {
  const t0 = Date.now();
  for (;;) { if (await pred()) return true; if (Date.now() - t0 > ms) return false; await sleep(step); }
}
await store.load?.();
for (const id of [A, B]) {
  fs.mkdirSync(path.join(tmpHome, id), { recursive: true });
  await store.upsertWorkspace({ id, name: id, kind: 'scratch', repoPath: '', worktreePath: path.join(tmpHome, id), status: 'idle', createdAt: Date.now(), hasInput: false });
}
const ws = (id) => store.getWorkspace(id);

// ── the route's contract, emulated (#904 owns the real one): argv → entry → handler, one journal line per write ──
const journal = [];
const coerce = (arg, raw) => {
  if (arg.type === 'number') return Number(raw);
  if (arg.type === 'boolean') return raw === true || raw === 'true' || raw === 'on';
  if (arg.type === 'json') return typeof raw === 'string' ? JSON.parse(raw) : raw;
  return raw;
};
async function callAgent(caller, verb, target, argv = []) {
  const e = AGENT_REGISTRY_ENTRIES.find((x) => x.verb === verb);
  if (!e) throw new Error(`no agent verb ${verb}`);
  if (e.targetRequired && !target) throw new Error(`agent ${verb}: target required`);
  const args = e.args.map((a, i) => (argv[i] === undefined ? undefined : coerce(a, argv[i])));
  while (args.length && args[args.length - 1] === undefined) args.pop();
  let outcome = 'ok', reason;
  try {
    const r = await apiHandlers[e.method](...(e.targetRequired ? [target, ...args] : args));
    return JSON.parse(JSON.stringify(r ?? null)); // `--json`: one JSON value
  } catch (err) { outcome = 'refused'; reason = err instanceof Error ? err.message : String(err); throw err; }
  finally { if (e.writes) journal.push({ at: Date.now(), caller, method: e.method, target: e.targetRequired ? target : undefined, outcome, ...(reason ? { reason } : {}) }); }
}

// ── stub CLI: one `result` per consumed prompt; `hold` parks the turn until interrupt; /compact answers with a compact_boundary ──
const SESSION = { [A]: 'sess-A', [B]: 'sess-B' };
const calls = []; // one per query() start
let n = 0, lastUuid = {};
const tdir = () => sdk.transcriptDirOfWorkspace(ws(B));
const transcript = (id, obj) => { const d = sdk.transcriptDirOfWorkspace(ws(id)); fs.mkdirSync(d, { recursive: true }); fs.appendFileSync(path.join(d, `${SESSION[id]}.jsonl`), JSON.stringify(obj) + '\n'); };
sdk.__setQueryFactoryForTests(({ prompt, options }) => {
  const wsId = options?.cwd?.endsWith(A) ? A : B;
  const call = { wsId, n: calls.length + 1, options, prompts: [], hold: false, ended: false, model: [], effort: [], mode: [], rewound: [], abort: null };
  calls.push(call);
  const queue = []; let poke = () => {};
  void (async () => { try { for await (const m of prompt) { queue.push(m); poke(); } } catch { /* torn down */ } })();
  const textOf = (m) => { const c = m?.message?.content; return typeof c === 'string' ? c : (c ?? []).map((b) => b.text ?? '').join(''); };
  return {
    async *[Symbol.asyncIterator]() {
      yield { type: 'system', subtype: 'init', session_id: SESSION[wsId], tools: [], slash_commands: [] };
      while (!call.ended) {
        if (!queue.length) { await new Promise((r) => { poke = r; }); continue; }
        const m = queue.shift(); const text = textOf(m); call.prompts.push(text);
        const uuid = m.uuid ?? `u${++n}`;
        transcript(wsId, { type: 'user', uuid, parentUuid: lastUuid[wsId] ?? null, sessionId: SESSION[wsId], message: { role: 'user', content: text }, timestamp: new Date().toISOString() });
        lastUuid[wsId] = uuid;
        if (call.hold) { await new Promise((_, rej) => { call.abort = () => rej(new Error('interrupted by test')); }); }
        if (text.startsWith('/compact')) {
          yield { type: 'system', subtype: 'compact_boundary', session_id: SESSION[wsId], compact_metadata: { trigger: 'manual', pre_tokens: 90000, post_tokens: 12000 } };
        } else {
          const au = `a${++n}`;
          transcript(wsId, { type: 'assistant', uuid: au, parentUuid: uuid, sessionId: SESSION[wsId], message: { role: 'assistant', content: [{ type: 'text', text: `answer to ${text}` }], model: 'claude-fake' }, timestamp: new Date().toISOString() });
          lastUuid[wsId] = au;
        }
        yield { type: 'result', subtype: 'success', session_id: SESSION[wsId], is_error: false, num_turns: 1, duration_ms: 1, total_cost_usd: 0, result: `answer to ${text}` };
      }
    },
    interrupt: async () => { call.interrupted = true; call.abort?.(); call.ended = true; poke(); },
    setModel: async (m) => { call.model.push(m); }, setPermissionMode: async (m) => { call.mode.push(m); },
    applyFlagSettings: async (s) => { call.effort.push(s.effortLevel); },
    rewindFiles: async (id, o) => { call.rewound.push({ id, dryRun: !!o?.dryRun }); return { canRewind: true, filesChanged: ['f.txt'], insertions: 3, deletions: 1 }; },
    toggleMcpServer: async (n, on) => { call.mcp = [...(call.mcp ?? []), `toggle ${n} ${on}`]; }, reconnectMcpServer: async (n) => { call.mcp = [...(call.mcp ?? []), `reconnect ${n}`]; },
    mcpServerStatus: async () => ({}), supportedCommands: async () => [], supportedModels: async () => [],
    getContextUsage: async () => { await new Promise(() => {}); },
  };
});
sdk.__setKillKeeperForTests?.(async () => {});

const evs = (wsId, type) => events.filter((e) => e.wsId === wsId && e.ev.type === type).map((e) => e.ev);
const turnEnds = (wsId) => evs(wsId, 'turn-end').length;
const idle = (id) => ws(id)?.status === 'idle';
const turnDone = (wsId, k) => waitUntil(() => turnEnds(wsId) >= k, 8000);
const out = { arm: ARM };
let ok = false;
const keepalive = setInterval(() => {}, 250);
// what the CLI's hooks would feed the spool tailer (the stub has none), through the same funnel the window's status dot reads
let seen = 0;
const tap = setInterval(() => {
  for (; seen < events.length; seen++) {
    const { wsId, ev } = events[seen];
    if (ev.type === 'user-message' && !ev.queued) act.applyAgentEvent(wsId, 'submit', undefined);
    if (ev.type === 'turn-end') act.applyAgentEvent(wsId, 'stop', undefined);
  }
}, 10);

if (ARM === 'send_history') {
  const pre = { calls: calls.length, history: (await callAgent(A, 'history', B)).length };
  await callAgent(A, 'send', B, ['hello-896']);
  const done = await turnDone(B, 1);
  const history = await callAgent(A, 'history', B);
  const userRows = history.filter((e) => e.type === 'user-message' && String(e.text).includes('hello-896'));
  const answer = history.filter((e) => e.type === 'assistant-text' || e.type === 'assistant-message' || JSON.stringify(e).includes('answer to hello-896'));
  Object.assign(out, { pre, done, bPrompts: calls.filter((c) => c.wsId === B).flatMap((c) => c.prompts), aCalls: calls.filter((c) => c.wsId === A).length, userRows: userRows.length, answerRows: answer.length, types: history.map((e) => e.type) });
  ok = pre.calls === 0 && pre.history === 0 && done && out.bPrompts.includes('hello-896') && out.aCalls === 0 && userRows.length === 1 && answer.length >= 1;
} else if (ARM === 'interrupt_rewind') {
  await callAgent(A, 'send', B, ['keep-this']); await turnDone(B, 1);
  const h1 = await callAgent(A, 'history', B);
  const undo = h1.find((e) => e.type === 'user-message' && e.rewindId);
  calls.at(-1).hold = true;
  await callAgent(A, 'send', B, ['long-turn']);
  const running = await waitUntil(() => ws(B).status === 'running', 5000);
  const live = calls.at(-1);
  await callAgent(A, 'interrupt', B);
  const stopped = await waitUntil(() => turnEnds(B) >= 2 && idle(B), 8000);
  Object.assign(out, { running, interrupted: !!live.interrupted, stopped, turnEnds: turnEnds(B) });
  // rewind: undo the SECOND user message (the first turn is kept)
  const h2 = await callAgent(A, 'history', B);
  const users = h2.filter((e) => e.type === 'user-message' && e.rewindId);
  const target = users.find((e) => String(e.text).includes('long-turn'));
  const prev = users.find((e) => String(e.text).includes('keep-this'));
  const prev2 = await callAgent(A, 'rewind-preview', B, [target?.rewindId]);
  const histBefore = (await callAgent(A, 'history', B)).length;
  const res = await callAgent(A, 'rewind', B, [target?.rewindId, prev?.rewindId]);
  const rewindEv = evs(B, 'session/rewind').filter((e) => e.rewindId === target?.rewindId);
  const h3 = await callAgent(A, 'history', B);
  const has = (h, t) => h.some((e) => e.type === 'user-message' && String(e.text).includes(t));
  Object.assign(out, { undoFound: !!undo, preview: prev2, previewDidNotCut: histBefore === h2.length, rewindEvent: res?.type, windowSawRewind: rewindEv.length, keepsFirst: has(h3, 'keep-this'), dropsUndone: !has(h3, 'long-turn'), cut: ws(B).sdkRewindCut });
  ok = running && live.interrupted && stopped && !!undo && prev2.canRewind === true && prev2.filesChanged?.length === 1 && out.previewDidNotCut &&
    res?.type === 'session/rewind' && rewindEv.length === 1 && out.keepsFirst && out.dropsUndone && typeof ws(B).sdkRewindCut === 'string';
} else if (ARM === 'queue') {
  await callAgent(A, 'send', B, ['seed']); await turnDone(B, 1);
  calls.at(-1).hold = true;
  await callAgent(A, 'send', B, ['running']);
  await waitUntil(() => ws(B).status === 'running', 5000);
  for (const t of ['q1', 'q2', 'q3']) await callAgent(A, 'send', B, [t]);
  const windowQueue = () => { const u = evs(B, 'queue-update'); return (u.at(-1)?.queued ?? []).map((q) => ({ id: q.id, text: q.text, coalesceWithNext: q.coalesceWithNext })); };
  await waitUntil(() => windowQueue().length === 3, 5000);
  const same = async (label) => { const cli = await callAgent(A, 'queue-list', B); const win = windowQueue(); return { label, cli, win, eq: JSON.stringify(cli) === JSON.stringify(win) }; };
  const steps = [await same('initial')];
  const id = (t) => windowQueue().find((q) => q.text.includes(t))?.id;
  const edit = await callAgent(A, 'queue-edit', B, [id('q1'), 'q1-edited']); steps.push(await same('edit'));
  const move = await callAgent(A, 'queue-move', B, [id('q3'), '-1']); steps.push(await same('move'));
  const co = await callAgent(A, 'queue-coalesce', B, [id('q1-edited'), 'true']); steps.push(await same('coalesce'));
  const rm = await callAgent(A, 'queue-remove', B, [id('q2')]); steps.push(await same('remove'));
  const rmGone = await callAgent(A, 'queue-remove', B, ['no-such-id']);
  let badDir = false; try { await callAgent(A, 'queue-move', B, [id('q1-edited'), '2']); } catch { badDir = true; }
  const finalOrder = (await callAgent(A, 'queue-list', B)).map((q) => q.text);
  Object.assign(out, { badDir, edit, move, co, rm, rmGone, finalOrder, steps: steps.map((s) => ({ label: s.label, eq: s.eq, texts: s.cli.map((q) => q.text) })) });
  ok = steps.every((s) => s.eq) && edit === true && move === true && co === true && rm === true && rmGone === false && badDir &&
    JSON.stringify(finalOrder) === JSON.stringify(['q1-edited', 'q3']) && steps.at(-1).cli.find((q) => q.text === 'q1-edited')?.coalesceWithNext === true;
} else if (ARM === 'settings') {
  await callAgent(A, 'send', B, ['seed']); await turnDone(B, 1);
  const first = calls.at(-1);
  await callAgent(A, 'model', B, ['claude-fake-model']);
  await callAgent(A, 'effort', B, ['high']);
  await callAgent(A, 'permission-mode', B, ['plan']);
  const refuses = async (verb, argv) => { try { await callAgent(A, verb, B, argv); return false; } catch { return true; } };
  const badEffort = await refuses('effort', ['bogus']) && ws(B).sdkEffort === 'high';
  const badMode = await refuses('permission-mode', ['bogus']) && ws(B).sdkPermissionMode === 'plan';
  const live = { model: first.model, effort: first.effort, mode: first.mode };
  const persisted = { model: ws(B).model, effort: ws(B).sdkEffort, mode: ws(B).sdkPermissionMode };
  // the NEXT session start (after /clear the live session is stopped) reads the same settings
  await callAgent(A, 'clear', B);
  await callAgent(A, 'send', B, ['after-clear']); await turnDone(B, 2);
  const next = calls.at(-1);
  Object.assign(out, { badEffort, badMode, live, persisted, nextStartOptions: { model: next.options?.model, effort: next.options?.effort, permissionMode: next.options?.permissionMode }, startedNew: next !== first });
  ok = live.model.includes('claude-fake-model') && live.effort.includes('high') && live.mode.includes('plan') &&
    persisted.model === 'claude-fake-model' && persisted.effort === 'high' && persisted.mode === 'plan' && next !== first &&
    next.options?.model === 'claude-fake-model' && next.options?.permissionMode === 'plan' && next.options?.effort === 'high' && badEffort && badMode;
} else if (ARM === 'compact') {
  await callAgent(A, 'send', B, ['seed']); await turnDone(B, 1);
  const idleOutcome = await callAgent(A, 'compact', B, ['keep the API names']);
  await waitUntil(() => evs(B, 'notice').some((n) => n.kind === 'compact-boundary'), 8000);
  const boundary = evs(B, 'notice').filter((n) => n.kind === 'compact-boundary');
  const first = calls.at(-1);
  calls.at(-1).hold = true;
  await callAgent(A, 'send', B, ['busy']);
  await waitUntil(() => ws(B).status === 'running', 5000);
  const busyOutcome = await callAgent(A, 'compact', B, []);
  const queued = (await callAgent(A, 'queue-list', B)).map((q) => q.text);
  first.abort?.();
  const compactPrompts = first.prompts.filter((p) => p.startsWith('/compact'));
  Object.assign(out, { idleOutcome, busyOutcome, boundary: boundary.map((b) => b.text), prompts: first.prompts, queued });
  ok = idleOutcome === 'sent' && busyOutcome === 'queued' && first.prompts[1] === '/compact keep the API names' && boundary.length >= 1 &&
    boundary[0].text === 'Conversation compacted (manual) — 90.0k → 12.0k tokens' && queued.length === 1 && queued[0] === '/compact' && compactPrompts.length >= 1 &&
    !first.prompts.some((p) => /peer|from agent/i.test(p));
} else if (ARM === 'journal_json') {
  // the registry is complete and honest about writes; a refusal still journals; every verb's result is one JSON value
  const READS = new Set(['history', 'rewind-preview', 'queue-list', 'default-model', 'mcp-status', 'tasks-list']);
  const hostSet = new Set(HOST_API_METHODS);
  const bad = AGENT_REGISTRY_ENTRIES.filter((e) => e.noun !== 'agent' || !hostSet.has(e.method) || e.writes === READS.has(e.verb) || (e.secret !== false));
  const dupes = AGENT_REGISTRY_ENTRIES.filter((e, i, a) => a.findIndex((x) => x.verb === e.verb) !== i || a.findIndex((x) => x.method === e.method) !== i);
  const untargeted = AGENT_REGISTRY_ENTRIES.filter((e) => !e.targetRequired).map((e) => e.verb);
  let refusedNoTarget = false; try { await callAgent(A, 'send', undefined, ['x']); } catch { refusedNoTarget = true; }
  const before = journal.length;
  // drive every verb that can run against the stub session; each is exercised through the route emulation
  await callAgent(A, 'send', B, ['seed']); await turnDone(B, 1);
  const h = await callAgent(A, 'history', B);
  const rid = h.find((e) => e.type === 'user-message' && e.rewindId)?.rewindId;
  const runs = [
    ['history', []], ['rewind-preview', [rid]], ['queue-list', []], ['default-model', []], ['mcp-status', []], ['tasks-list', []],
    ['interrupt', []], ['model', ['claude-fake-model']], ['effort', ['low']], ['permission-mode', ['default']], ['compact', []], ['queue-remove', ['nope']],
    ['queue-edit', ['nope', 'x']], ['queue-move', ['nope', '1']], ['queue-coalesce', ['nope', 'true']], ['tasks-stop', ['nope']], ['tasks-background', []],
    ['status', []], ['remote-control', ['false']],
    ['run-bash', ['true']], ['queue-add', ['held']], ['queue-flush', []], ['queue-drop', ['no-such-held']], ['mcp-refresh', []], ['mcp-reconnect', ['none']], ['mcp-toggle', ['none', 'false']],
    ['permission-reply', ['no-such-request', '{"behavior":"deny"}']], ['answer', ['no-such-request', '{"kind":"permission","behavior":"deny"}']], ['clear', []], ['send', ['after-clear']],
  ];
  const results = {}; let allJson = true; const failures = [];
  for (const [verb, argv] of runs) {
    const j0 = journal.length;
    let r;
    try { r = await callAgent(A, verb, B, argv); } catch (err) { failures.push(`${verb}: ${err.message}`); continue; }
    try { allJson = allJson && JSON.stringify(JSON.parse(JSON.stringify(r))) === JSON.stringify(r); } catch { allJson = false; }
    const e = AGENT_REGISTRY_ENTRIES.find((x) => x.verb === verb);
    results[verb] = { lines: journal.length - j0, writes: e.writes };
  }
  const wrongLines = Object.entries(results).filter(([, v]) => v.lines !== (v.writes ? 1 : 0)).map(([k]) => k);
  // a refused write (unknown workspace) leaves a journal line with outcome refused + the reason
  const j1 = journal.length; let refusedErr = ''; try { await callAgent(A, 'fork', 'ws-does-not-exist', ['u-none']); } catch (err) { refusedErr = String(err.message); }
  const refusedLine = journal.slice(j1);
  Object.assign(out, { entries: AGENT_REGISTRY_ENTRIES.length, bad: bad.map((e) => e.verb), dupes: dupes.map((e) => e.verb), untargeted, refusedNoTarget, wrongLines, failures, allJson, refusedLine, journalLines: journal.length - before, callers: [...new Set(journal.map((j) => j.caller))] });
  ok = bad.length === 0 && dupes.length === 0 && refusedNoTarget && wrongLines.length === 0 && allJson && failures.length === 0 && Object.keys(results).length === runs.length &&
    refusedLine.length === 1 && refusedLine[0].outcome === 'refused' && !!refusedLine[0].reason && journal.every((j) => j.caller === A && typeof j.method === 'string' && j.at > 0);
}

clearInterval(keepalive); clearInterval(tap);
console.log(JSON.stringify({ ...out, ok }));
process.exit(ok ? 0 : 1);
