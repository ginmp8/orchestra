// #897 — what the CLI types (`allow|deny`, `label` / `Question=label`) → the reply the window's dialog sends. Pure.
// The window answers a permission with its ORIGINAL input (allow) or a message (deny), a question with
// `{...input, answers}`; the CLI does the same, and refuses what the window cannot answer (not pending, wrong verb).
import type { AgentAnswerableEvent, AgentAnswerableReply, AgentPermissionReply } from './types.ts';
import { ASK_USER_QUESTION, buildAskUserQuestionReply, parseAskUserQuestion } from './ask-user-question.ts';

export type AdaptResult<T> = { ok: true; reply: T } | { ok: false; error: string };

type LiveRequest = Extract<AgentAnswerableEvent, { type: 'permission-request' }>;

function pending(live: AgentAnswerableEvent[] | null, requestId: string): LiveRequest | string {
  if (live === null) return 'the workspace has no live session';
  const hit = live.find((a): a is LiveRequest => a.type === 'permission-request' && a.requestId === requestId);
  return hit ?? `no pending request ${requestId} (already answered, or gone with its turn)`;
}

/** `agent permission <ws> <request> allow|deny` → the reply the permission dialog sends. */
export function adaptPermission(
  live: AgentAnswerableEvent[] | null, requestId: string, decision: unknown, deniedBy: string,
): AdaptResult<AgentPermissionReply> {
  if (decision !== 'allow' && decision !== 'deny') return { ok: false, error: `decision must be allow or deny, got ${JSON.stringify(decision)}` };
  const req = pending(live, requestId);
  if (typeof req === 'string') return { ok: false, error: req };
  if (req.name === ASK_USER_QUESTION && parseAskUserQuestion(req.name, req.input)) return { ok: false, error: `${requestId} is a question: answer it with \`orchestra agent answer\`` };
  if (req.name === 'ExitPlanMode') return { ok: false, error: `${requestId} is a plan approval (it also leaves plan mode): answer it in the window` };
  return decision === 'allow'
    ? { ok: true, reply: { behavior: 'allow', updatedInput: req.input } }
    : { ok: true, reply: { behavior: 'deny', message: `Denied by ${deniedBy} through the CLI.` } };
}

/** `agent answer <ws> <request> <answer…>`: a bare `label` answers the first question still open, `Question=label` names it
 *  (repeat it for a multi-select). Every question answered, one label for a single-select — the window's rules. */
export function adaptAnswer(live: AgentAnswerableEvent[] | null, requestId: string, answers: unknown): AdaptResult<AgentAnswerableReply> {
  const req = pending(live, requestId);
  if (typeof req === 'string') return { ok: false, error: req };
  const parsed = parseAskUserQuestion(req.name, req.input);
  if (!parsed) return { ok: false, error: `${requestId} is not a question: answer it with \`orchestra agent permission\`` };
  const tokens = (Array.isArray(answers) ? answers : [answers]).filter((t): t is string => typeof t === 'string' && t.trim() !== '');
  if (tokens.length === 0) return { ok: false, error: 'no answer given' };
  const picked = new Map<string, string[]>();
  for (const tok of tokens) {
    const named = [...parsed.questions].sort((a, b) => b.question.length - a.question.length).find((q) => tok.startsWith(`${q.question}=`));
    const target = named ?? parsed.questions.find((q) => !picked.has(q.question));
    if (!target) return { ok: false, error: `more answers than questions (${parsed.questions.length}): ${tok.slice(0, 60)}` };
    const label = (named ? tok.slice(named.question.length + 1) : tok).trim();
    if (!label || label.length > 2000) return { ok: false, error: `empty or too long answer for: ${target.question.slice(0, 80)}` };
    picked.set(target.question, [...(picked.get(target.question) ?? []), label]);
  }
  for (const q of parsed.questions) {
    const got = picked.get(q.question) ?? [];
    if (got.length === 0) return { ok: false, error: `unanswered: ${q.question.slice(0, 80)}` };
    if (!q.multiSelect && got.length !== 1) return { ok: false, error: `one answer only: ${q.question.slice(0, 80)}` };
  }
  return {
    ok: true,
    reply: { kind: 'permission', reply: { behavior: 'allow', updatedInput: buildAskUserQuestionReply(req.input, parsed.questions, Object.fromEntries(picked)) } },
  };
}
