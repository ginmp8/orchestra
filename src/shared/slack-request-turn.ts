// #1232 — which turn of the CLI's transcript answered a Slack request, for a turn end no host saw (an app restart: the keeper drops
// the CLI's output while nobody is attached). Pure. Anything not provably that request's own turn is never `answered`.

import { isWakeOrder } from './bus-wake.ts';
import { recognizeFormattedPeerMessage } from './peer-messages.ts';
import { rewoundUuids } from './agent-transcript.ts';

export type SlackRequestTurn =
  /** The request never reached the transcript. */
  | { state: 'absent' }
  /** Read, and the turn has not ended. */
  | { state: 'open' }
  /** `turn` names the answering message: two requests read in one turn share it. */
  | { state: 'answered'; text: string; turn: string; durationMs: number }
  /** The turn also read something typed in Orchestra: its answer is not the thread's to see. */
  | { state: 'private' }
  /** The turn ended with no answer (interrupted, API error, cut short). */
  | { state: 'unanswered' };

/** `text` without its block `part` (alone, or set off by blank lines: a merged turn, a `!bash` output ahead of it); null when it has none. */
export function cutBlock(text: string, part: string): string | null {
  if (!part) return null;
  for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + 1)) {
    const before = text.slice(0, i);
    const after = text.slice(i + part.length);
    if ((!before.trim() || before.endsWith('\n\n')) && (!after.trim() || after.startsWith('\n\n'))) return before + after;
  }
  return null;
}

/** What is left of one message once every known request is cut out of it, when a person typed it: '' for Slack's own requests and for
 *  Orchestra's machine messages (a wake order, another agent's message). */
export function typedBeside(text: string, prompts: readonly string[]): string {
  let left = text;
  for (const p of prompts) left = cutBlock(left, p) ?? left;
  left = left.trim();
  return !left || isWakeOrder(left) || recognizeFormattedPeerMessage(left) || left.startsWith('<task-notification>') ? '' : left;
}

interface Line {
  type?: string;
  uuid?: string;
  timestamp?: string;
  isSidechain?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  isApiErrorMessage?: boolean;
  /** `user` lines: the prompt they belong to — a tool result or a CLI-made line of the same turn carries the opener's. */
  promptId?: string;
  origin?: { kind?: string };
  attachment?: { type?: string; commandMode?: string; isMeta?: boolean; prompt?: unknown; origin?: { kind?: string } };
  message?: { id?: string; stop_reason?: string | null; content?: unknown };
}

const blockTypes = (content: unknown): string[] => (Array.isArray(content) ? content.map((b) => String((b as { type?: unknown })?.type ?? '')) : []);

/** The texts of a message; a picture or a PDF sent with none still counts as something said. */
function saidIn(content: unknown): string[] {
  const texts = textsOf(content).filter((t) => t.trim());
  return texts.length ? texts : blockTypes(content).some((t) => t === 'image' || t === 'document') ? ['(attachment)'] : [];
}

const isToolResult = (e: Line): boolean => blockTypes(e.message?.content).includes('tool_result');

function textsOf(content: unknown): string[] {
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((b) => ((b as { type?: unknown })?.type === 'text' && typeof (b as { text?: unknown }).text === 'string' ? [(b as { text: string }).text] : []));
}

/** The message a line puts in front of the model: the texts of a turn's opener or of a message read during it; null otherwise. */
function messageOf(e: Line): { opener: boolean; texts: string[] } | null {
  if (e.type === 'user') {
    if (e.isMeta === true || e.isCompactSummary === true) return null;
    if (isToolResult(e)) return null;
    const texts = saidIn(e.message?.content);
    if (!texts.length) return null;
    return { opener: true, texts: e.origin?.kind === 'task-notification' ? [] : texts };
  }
  const a = e.attachment;
  if (e.type !== 'attachment' || a?.type !== 'queued_command' || a.isMeta === true) return null;
  if ((a.commandMode && a.commandMode !== 'prompt') || a.origin?.kind === 'task-notification') return null;
  return { opener: false, texts: saidIn(a.prompt) };
}

/** A request is recorded before its text is sent: an older line with the same text is another request's. */
const SINCE_SLACK_MS = 1_000;

/** The turn that read `prompt` at or after `since`; `known` = every request still owed here (their texts are not the owner's typing). */
export function readSlackRequestTurn(jsonl: string, prompt: string, known: readonly string[], since: number): SlackRequestTurn {
  const all: Line[] = [];
  for (const raw of jsonl.split('\n')) {
    if (!raw.trim()) continue;
    try {
      const e = JSON.parse(raw) as Line;
      if (e && typeof e === 'object' && e.isSidechain !== true) all.push(e);
    } catch {
      /* a torn or cut line */
    }
  }
  const rewound = rewoundUuids(all as Parameters<typeof rewoundUuids>[0]);
  const lines = all.filter((e) => !e.uuid || !rewound.has(e.uuid));
  const messages = lines.map(messageOf);
  const at = (i: number): number => Date.parse(lines[i]?.timestamp ?? '') || 0;
  // The LAST time it was read: a restart may have sent it again.
  let read = -1;
  for (let i = lines.length - 1; i >= 0 && read < 0; i--) if (at(i) >= since - SINCE_SLACK_MS && messages[i]?.texts.some((t) => cutBlock(t, prompt) !== null)) read = i;
  if (read < 0) return { state: 'absent' };
  let start = read;
  while (start > 0 && !messages[start]?.opener) start--;

  const turn = lines[start]?.promptId;
  let typed = false;
  let failed = false;
  let next = false;
  let answer = null as { id: string; texts: string[]; at: number } | null;
  for (let i = start; i < lines.length; i++) {
    const m = messages[i];
    // Another prompt's line ends the turn (a scheduled wake is `isMeta`). The SAME prompt's goes on: a blocking Stop hook or a reply
    // cut at the token limit is followed by the final answer. With no prompt id, any line after the answer ends it.
    const l = lines[i]!;
    if (i > read && l.type === 'user' && !isToolResult(l) && (turn && l.promptId ? l.promptId !== turn : !!answer)) {
      if (m?.texts.some((t) => t.startsWith('[Request interrupted'))) failed = true;
      next = true;
      break;
    }
    if (m) {
      // A new turn — or a message read once the answer was written, which is the next turn's.
      if (i > read && (m.opener || answer)) {
        if (m.opener && m.texts.some((t) => t.startsWith('[Request interrupted'))) failed = true;
        next = true;
        break;
      }
      if (m.texts.some((t) => typedBeside(t, known) !== '')) typed = true;
      continue;
    }
    const e = lines[i]!;
    if (e.type !== 'assistant' || i < read) continue;
    if (e.isApiErrorMessage === true) {
      failed = true;
      continue;
    }
    const stop = e.message?.stop_reason;
    const id = e.message?.id ?? e.uuid ?? String(i);
    if (stop === 'tool_use') answer = null;
    else if (stop === 'end_turn' || stop === 'stop_sequence' || stop === 'max_tokens') {
      const texts = textsOf(e.message?.content);
      if (answer?.id === id) answer.texts.push(...texts);
      else if (texts.length) answer = { id, texts, at: at(i) };
      failed = false;
    }
  }
  const ended = !!answer || failed || next;
  if (!ended) return { state: 'open' };
  if (typed) return { state: 'private' };
  if (failed || !answer) return { state: 'unanswered' };
  const text = answer.texts.join('\n').trim();
  return text ? { state: 'answered', text, turn: answer.id, durationMs: Math.max(0, answer.at - at(read)) } : { state: 'unanswered' };
}
