// #1232 — a Slack request's reply Orchestra did NOT post: the line said in the workspace's conversation (never in Slack), persisted
// on the workspace (`sdkSlackNotices`) so a reopened pane still shows it. Pure; the live emit and the history use this one builder.

import type { AgentEvent } from './types.ts';
import { stamp, type NormalizeContext } from './agent-events.ts';

export const SLACK_UNSENT_PRIVATE = 'Slack : réponse non postée dans le fil — ce tour a aussi lu un message écrit dans Orchestra. Demande « poste la réponse dans le fil » pour l’envoyer.';
export const SLACK_UNSENT_UNANSWERED = 'Slack : réponse non postée dans le fil — le tour de la demande s’est arrêté sans réponse.';
export const SLACK_UNSENT_UNKNOWN = 'Slack : réponse non postée dans le fil — impossible de dire quel tour répond à une demande en attente.';
export const SLACK_UNSENT_PENDING = 'Slack : une demande du fil attend toujours sa réponse — rien n’a été posté.';

export interface SlackUnsentNotice {
  at: number;
  text: string;
}

export const MAX_SLACK_UNSENT_NOTICES = 20;

export const slackUnsentRow = (ctx: NormalizeContext, n: SlackUnsentNotice): AgentEvent => ({ ...stamp(ctx, { type: 'notice' as const, kind: 'warning' as const, text: n.text }), at: n.at });

/** Merge the persisted lines into a backfill by `at`; the events' own order is untouched. */
export function interleaveSlackUnsent(events: AgentEvent[], entries: readonly SlackUnsentNotice[], ctx: NormalizeContext): AgentEvent[] {
  const rows = [...entries].sort((a, b) => a.at - b.at);
  if (!rows.length) return events;
  const out: AgentEvent[] = [];
  let i = 0;
  for (const ev of events) {
    while (i < rows.length && rows[i]!.at < (ev as { at: number }).at) out.push(slackUnsentRow(ctx, rows[i++]!));
    out.push(ev);
  }
  while (i < rows.length) out.push(slackUnsentRow(ctx, rows[i++]!));
  return out;
}
