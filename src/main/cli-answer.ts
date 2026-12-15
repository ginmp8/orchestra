// #897 — answering for the human: the /call route hands an `agentSdkPermissionReply` / `agentSdkAnswerableReply` call here.
// Order: self-approval refusal → adapt the CLI words → the SAME host handler the window's dialog calls. Never answers unless pending.
import type { AgentAnswerableEvent, AgentAnswerableReply, AgentPermissionReply } from '../shared/types.ts';
import { adaptAnswer, adaptPermission } from '../shared/cli-answer-adapt.ts';
import { refuseSelfApproval, SELF_APPROVAL_METHODS } from './cli-self-approval.ts';

export interface AnswerDeps {
  /** What the target session has parked right now (`sdkLiveAnswerables`); null = no live session. */
  liveOf: (wsId: string) => AgentAnswerableEvent[] | null;
  handlers: {
    agentSdkPermissionReply: (wsId: string, requestId: string, reply: AgentPermissionReply) => Promise<void>;
    agentSdkAnswerableReply: (wsId: string, requestId: string, answer: AgentAnswerableReply) => Promise<void>;
  };
}
/** `refused` = the route journals the line `refused` with `error` as the reason (every non-ok outcome of an answer is one). */
export type AnswerOutcome = { ok: true; result: null } | { ok: false; refused: true; error: string };

export function isAnswerMethod(method: string): boolean {
  return SELF_APPROVAL_METHODS.includes(method);
}

/** `args` = [targetWs (host-resolved), requestId, decision | answers]; `callerWs` = the host-resolved caller ('' = the human's terminal). */
export async function answerForHuman(call: { callerWs: string; method: string; args: unknown[] }, deps: AnswerDeps): Promise<AnswerOutcome> {
  const [target, requestId, what] = call.args;
  if (!isAnswerMethod(call.method)) return { ok: false, refused: true, error: `not an answer method: ${call.method}` };
  if (typeof target !== 'string' || !target) return { ok: false, refused: true, error: 'a workspace target is required' };
  if (typeof requestId !== 'string' || !requestId) return { ok: false, refused: true, error: 'a request id is required' };
  const self = refuseSelfApproval(call.callerWs, target);
  if (self) return { ok: false, refused: true, error: self };
  const live = deps.liveOf(target);
  if (call.method === 'agentSdkPermissionReply') {
    const r = adaptPermission(live, requestId, what, call.callerWs ? `workspace ${call.callerWs}` : 'the human');
    if (!r.ok) return { ok: false, refused: true, error: r.error };
    await deps.handlers.agentSdkPermissionReply(target, requestId, r.reply);
  } else {
    const r = adaptAnswer(live, requestId, what);
    if (!r.ok) return { ok: false, refused: true, error: r.error };
    await deps.handlers.agentSdkAnswerableReply(target, requestId, r.reply);
  }
  return { ok: true, result: null };
}

/** The /call override for the two answer methods (registered by `dispatchCallRequest`): `args` = [resolved target, request, decision | answers]. Any other method → null (the plain handler). */
export function answerCallOverride(deps: AnswerDeps) {
  return async (ctx: { callerWs: string; method: string; args: readonly unknown[] }): Promise<{ ok: true; result: unknown } | { ok: false; error: string } | null> => {
    if (!isAnswerMethod(ctx.method)) return null;
    const out = await answerForHuman({ callerWs: ctx.callerWs, method: ctx.method, args: [...ctx.args] }, deps);
    return out.ok ? { ok: true, result: null } : { ok: false, error: out.error };
  };
}
