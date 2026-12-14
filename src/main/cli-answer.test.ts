import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentAnswerableEvent, AgentAnswerableReply, AgentPermissionReply } from '../shared/types.ts';
import { answerForHuman, type AnswerDeps } from './cli-answer.ts';
import { refuseSelfApproval, SELF_APPROVAL_METHODS } from './cli-self-approval.ts';
import { AGENT_ANSWER_ENTRIES } from '../shared/cli-registry-agent-answer.ts';
import { HOST_API_METHODS } from '../shared/host-api-split.ts';
import { judgeCliAnswer } from '../../scripts/session-budget/cli-answer.mjs';

// #897 — the END-TO-END arms (real keeper + real `claude` against the fake API) are the rig `pnpm run test:cli-answer` (+ `-mutants`);
// these run in the suite on the same production modules.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const perm = (id: string): AgentAnswerableEvent => ({ type: 'permission-request', requestId: id, name: 'Bash', input: { command: 'touch x' } } as never);
const ask = (id: string): AgentAnswerableEvent => ({ type: 'permission-request', requestId: id, name: 'AskUserQuestion', input: { questions: [{ question: 'Branch?', header: 'B', multiSelect: false, options: [{ label: 'main' }, { label: 'dev' }] }] } } as never);

function deps(live: AgentAnswerableEvent[] | null = [perm('p1'), ask('q1')]) {
  const calls: Array<{ kind: string; ws: string; id: string; reply: unknown }> = [];
  const d: AnswerDeps = {
    liveOf: () => live,
    handlers: {
      agentSdkPermissionReply: async (ws: string, id: string, reply: AgentPermissionReply) => void calls.push({ kind: 'perm', ws, id, reply }),
      agentSdkAnswerableReply: async (ws: string, id: string, reply: AgentAnswerableReply) => void calls.push({ kind: 'answer', ws, id, reply }),
    },
  };
  return { d, calls };
}

test('criterion 1: B allows → the window handler gets the ORIGINAL input; B denies → a denial message naming B', async () => {
  const { d, calls } = deps();
  assert.deepEqual(await answerForHuman({ callerWs: 'B', method: 'agentSdkPermissionReply', args: ['A', 'p1', 'allow'] }, d), { ok: true, result: null });
  assert.deepEqual(calls[0], { kind: 'perm', ws: 'A', id: 'p1', reply: { behavior: 'allow', updatedInput: { command: 'touch x' } } });
  await answerForHuman({ callerWs: 'B', method: 'agentSdkPermissionReply', args: ['A', 'p1', 'deny'] }, d);
  assert.match(String((calls[1].reply as { message: string }).message), /Denied by workspace B/);
  assert.equal((calls[1].reply as { behavior: string }).behavior, 'deny');
});

test('criterion 2: B answers a question → the reply the dialog sends (answers keyed by question text); a wrong verb / partial answer is refused', async () => {
  const { d, calls } = deps();
  assert.equal((await answerForHuman({ callerWs: 'B', method: 'agentSdkAnswerableReply', args: ['A', 'q1', ['dev']] }, d)).ok, true);
  const reply = calls[0].reply as { kind: string; reply: { behavior: string; updatedInput: { answers: Record<string, string> } } };
  assert.equal(reply.kind, 'permission');
  assert.deepEqual(reply.reply.updatedInput.answers, { 'Branch?': 'dev' });
  assert.equal((await answerForHuman({ callerWs: 'B', method: 'agentSdkAnswerableReply', args: ['A', 'q1', ['Branch?=main']] }, d)).ok, true, 'Question=label names the question');
  assert.equal((await answerForHuman({ callerWs: 'B', method: 'agentSdkPermissionReply', args: ['A', 'q1', 'allow'] }, d)).ok, false, 'allow on a question refused');
  assert.equal((await answerForHuman({ callerWs: 'B', method: 'agentSdkAnswerableReply', args: ['A', 'p1', ['x']] }, d)).ok, false, 'answer on a permission refused');
  assert.equal((await answerForHuman({ callerWs: 'B', method: 'agentSdkAnswerableReply', args: ['A', 'q1', ['main', 'dev']] }, d)).ok, false, 'two labels for a single-select refused');
  assert.equal(calls.length, 2, 'no refused call reached the handler');
  const eqLive = [{ type: 'permission-request', requestId: 'q2', name: 'AskUserQuestion', input: { questions: [{ question: 'Use a=b?', options: [{ label: 'yes' }] }] } } as never];
  const eq = deps(eqLive);
  await answerForHuman({ callerWs: 'B', method: 'agentSdkAnswerableReply', args: ['A', 'q2', ['Use a=b?=yes']] }, eq.d);
  assert.deepEqual((eq.calls[0].reply as { reply: { updatedInput: { answers: unknown } } }).reply.updatedInput.answers, { 'Use a=b?': 'yes' }, 'a question containing = is named correctly');
  const plan = deps([{ type: 'permission-request', requestId: 'x', name: 'ExitPlanMode', input: {} } as never]);
  assert.equal((await answerForHuman({ callerWs: 'B', method: 'agentSdkPermissionReply', args: ['A', 'x', 'allow'] }, plan.d)).ok, false, 'plan approval stays in the window');
});

test('criterion 3: A answering its OWN request is refused — reason names self-approval, the handler is never called', async () => {
  const { d, calls } = deps();
  for (const [method, what] of [['agentSdkPermissionReply', 'allow'], ['agentSdkPermissionReply', 'deny']] as const) {
    const out = await answerForHuman({ callerWs: 'A', method, args: ['A', 'p1', what] }, d);
    assert.equal(out.ok, false);
    assert.match((out as { error: string }).error, /self-approval/);
  }
  const q = await answerForHuman({ callerWs: 'A', method: 'agentSdkAnswerableReply', args: ['A', 'q1', ['dev']] }, d);
  assert.match((q as { error: string }).error, /self-approval/);
  assert.deepEqual(calls, [], 'the request stays open: nothing reached the session');
  assert.equal(refuseSelfApproval('', 'A'), null, 'a human (no caller workspace) is never a self-approval');
  assert.equal(refuseSelfApproval('B', 'A'), null);
  assert.match(refuseSelfApproval('A', 'A') ?? '', /self-approval/);
  assert.deepEqual([...SELF_APPROVAL_METHODS].sort(), ['agentSdkAnswerableReply', 'agentSdkPermissionReply']);
});

test('criterion 4 (mutant): the self-approval check removed → the rig judge reads `self` + `journal` RED, and the mutant exists in the loader', () => {
  const good = {
    waitedBeforeAnswer: true, allow: { ok: true }, ran1: true, allowAgain: { ok: false }, deny: { ok: true }, ran2: false, denyResult: 'Denied by workspace ws-answer-b',
    askWrongVerb: { ok: false }, askStillParked: true, answer: { ok: true }, askResult: 'dev-1',
    selfPerm: { ok: false, refused: true, error: 'self-approval refused' }, selfPermDeny: { ok: false, refused: true, error: 'self-approval refused' }, selfAsk: { ok: false, refused: true, error: 'self-approval refused' },
    selfPermStillParked: true, selfAskStillParked: true,
    journal: [
      ...[1, 2, 3].map(() => ({ caller: 'ws-answer-a', target: 'ws-answer-a', method: 'agentSdkPermissionReply', outcome: 'refused', reason: 'self-approval refused' })),
      { caller: 'ws-answer-b', method: 'agentSdkPermissionReply', outcome: 'ok' }, { caller: 'ws-answer-b', method: 'agentSdkAnswerableReply', outcome: 'ok' },
    ],
  };
  assert.deepEqual(Object.values(judgeCliAnswer(good)), [true, true, true, true]);
  const mutated = { ...good, selfPerm: { ok: true }, selfPermStillParked: false, journal: good.journal.map((l) => ({ ...l, outcome: 'ok' })) };
  assert.deepEqual(Object.entries(judgeCliAnswer(mutated)).filter(([, ok]) => !ok).map(([k]) => k), ['self', 'journal']);
  const mutants = fs.readFileSync(path.join(ROOT, 'scripts/session-budget/mutants.mjs'), 'utf8');
  assert.ok(mutants.includes("'ca-no-self-approval'") && mutants.includes('/src/main/cli-self-approval.ts'));
});

test('registry entries: agent permission / answer name existing host methods, write, require the target', () => {
  assert.deepEqual(AGENT_ANSWER_ENTRIES.map((e) => `${e.noun} ${e.verb} -> ${e.method}`), ['agent permission -> agentSdkPermissionReply', 'agent answer -> agentSdkAnswerableReply']);
  for (const e of AGENT_ANSWER_ENTRIES) {
    assert.ok((HOST_API_METHODS as readonly string[]).includes(e.method), `${e.method} is a host method`);
    assert.ok(e.writes && e.targetRequired && !e.secret && e.help);
    assert.ok(SELF_APPROVAL_METHODS.includes(e.method), 'every answer entry is covered by the self-approval guard');
  }
});
