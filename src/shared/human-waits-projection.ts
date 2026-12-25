// #1136 — the ONE « T'attend » list as a pure projection: the recorded waits (words, stops) + what is open elsewhere (formal questions,
// permissions, gates to the human), each of which keeps its own lifecycle and answer path.
import type { HumanWait } from './human-waits.ts';

/** A formal question or a permission request parked in a live session. */
export interface OpenAsk {
  workspaceId: string;
  requestId: string;
  kind: 'formal-question' | 'permission';
  line: string;
  openedAt: number;
}

export interface OpenGate {
  gateId: number;
  workspaceId: string;
  question: string;
  openedAt: number;
}

export interface HumanWaitSources {
  /** The waits in words and the stops, as recorded. */
  recorded: readonly HumanWait[];
  asks: readonly OpenAsk[];
  gates: readonly OpenGate[];
  /** Workspaces whose current turn asked a formal question → when that turn began. */
  formalTurns: ReadonlyMap<string, number>;
}

/** 8 hex characters, as every wait id: `orchestra wait list` prints that many and `wait settle` takes them back. */
function shortId(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}
export const askWaitId = (a: Pick<OpenAsk, 'workspaceId' | 'requestId'>): string => shortId(`ask:${a.workspaceId}:${a.requestId}`);
export const gateWaitId = (g: Pick<OpenGate, 'gateId'>): string => shortId(`gate:${g.gateId}`);
export const stopWaitId = (workspaceId: string): string => shortId(`stop:${workspaceId}`);

/** One list, oldest first. No words row for the turn that asked a formal question (its own row already says it). */
export function projectHumanWaits(s: HumanWaitSources): HumanWait[] {
  const saidFormally = (w: HumanWait): boolean => {
    const since = s.formalTurns.get(w.workspaceId);
    return since !== undefined && w.openedAt >= since;
  };
  return [
    ...s.recorded.filter((w) => w.kind === 'stopped' || (w.kind === 'words' && !saidFormally(w))),
    ...s.asks.map((a): HumanWait => ({ id: askWaitId(a), workspaceId: a.workspaceId, kind: a.kind, line: a.line, sure: true, openedAt: a.openedAt })),
    ...s.gates.map((g): HumanWait => ({ id: gateWaitId(g), workspaceId: g.workspaceId, kind: 'gate', line: oneLine(g.question), sure: true, openedAt: g.openedAt })),
  ].sort((a, b) => a.openedAt - b.openedAt || a.id.localeCompare(b.id));
}

const LINE_MAX = 140;
export function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > LINE_MAX ? `${flat.slice(0, LINE_MAX - 1)}…` : flat;
}

/** A formal question's own text is the line: no model call. */
export function questionLine(input: unknown, fallback = "Répondre à la question de l'agent"): string {
  const questions = (input as { questions?: Array<{ question?: unknown }> } | null)?.questions;
  const first = Array.isArray(questions) ? questions[0]?.question : undefined;
  if (typeof first !== 'string' || !first.trim()) return fallback;
  return oneLine(questions!.length > 1 ? `${first} (+${questions!.length - 1})` : first);
}

export function permissionLine(toolName: string, input: unknown, title?: string): string {
  const i = (input ?? {}) as { command?: unknown; file_path?: unknown };
  const detail = title ?? (typeof i.command === 'string' ? i.command : typeof i.file_path === 'string' ? i.file_path : '');
  return oneLine(detail ? `Autoriser ${toolName} : ${detail}` : `Autoriser ${toolName}`);
}

export type TurnStop = 'error' | 'max_turns';
export const stopLine = (stop: TurnStop): string =>
  stop === 'max_turns' ? "Relancer : le tour a atteint sa limite d'étapes" : "Relancer : le tour s'est arrêté sur une erreur";
