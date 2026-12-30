// #1140 — the owner writes a bare answer (« ok », « 2 ») to the bot OUTSIDE a thread while a wait was sent to him: it is held and the bot asks, in its thread,
// which wait it answers or whether it is a new demande. Pure: the words posted and the reading of the choice.
import { escapeSlackText } from './slack-core.ts';
import { isBareApproval } from './slack-wait.ts';

/** One wait that was sent to the owner and is still open: its thread (`key`) is where a picked message is delivered. */
export interface SentWait {
  key: string;
  workspaceId: string;
  waitId: string;
  /** The workspace's name and the wait's line, as the choice shows them. */
  name: string;
  line: string;
}

export const SLACK_NEW_REQUEST_LABEL = 'Nouvelle demande';

const ANSWER_CORE = /^(?:non|no|nope|nan|q?\d{1,2}|[a-e])$/;
const ANSWER_FILLER = /^(?:option|choix|et|and|n)$/;

/** Words that only make sense as an answer (« ok », « non », « 2 », « option B »). Anything else is a demande: a wait is answered in ITS thread. */
export function isBareSlackAnswer(text: string): boolean {
  if (isBareApproval(text)) return true;
  const words = text.replace(/<@[A-Z0-9]+(?:\|[^>]*)?>/g, ' ').toLowerCase().split(/[\s.,;:!…()°-]+/).filter(Boolean);
  return words.some((w) => ANSWER_CORE.test(w)) && words.every((w) => ANSWER_CORE.test(w) || ANSWER_FILLER.test(w) || isBareApproval(w));
}

const oneLine = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return escapeSlackText(t.length > max ? `${t.slice(0, max - 1)}…` : t);
};

export function slackWaitLabel(w: Pick<SentWait, 'name' | 'line'>): string {
  const line = oneLine(w.line, 120);
  return `*${oneLine(w.name, 60) || 'agent'}*${line ? ` — ${line}` : ''}`;
}

/** The bot's question under a held message: the sent waits numbered, « nouvelle demande » last. */
export function formatSlackHeldChoices(labels: readonly string[]): string {
  return [
    ':raised_hand: *Ce message répond à une attente, ou c’est une nouvelle demande ?* Rien ne part tant que tu n’as pas choisi.',
    '',
    ...labels.map((l, i) => `${i + 1}. ${l}`),
    `${labels.length + 1}. ${SLACK_NEW_REQUEST_LABEL}`,
    '',
    '_Réponds par un numéro dans ce fil._',
  ].join('\n');
}

export type SlackHeldChoice = { kind: 'wait'; index: number } | { kind: 'new' } | { kind: 'unclear' };

/** `2`, `2.`, `n°2` or « nouvelle demande ». Anything else (an « ok » included) picks nothing. */
export function parseSlackHeldChoice(text: string, waits: number): SlackHeldChoice {
  const body = text.replace(/<@[A-Z0-9]+(?:\|[^>]*)?>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase().replace(/[.!)]+$/, '');
  if (/^nouvelle( demande)?$/.test(body)) return { kind: 'new' };
  const m = /^(?:n°\s?)?(\d{1,2})$/.exec(body);
  const n = m ? Number(m[1]) : 0;
  if (n >= 1 && n <= waits) return { kind: 'wait', index: n - 1 };
  return n === waits + 1 ? { kind: 'new' } : { kind: 'unclear' };
}

export function formatSlackHeldHint(waits: number): string {
  return `:thinking_face: Je n’ai pas compris ton choix : réponds par un numéro de 1 à ${waits + 1} (${waits + 1} = ${SLACK_NEW_REQUEST_LABEL.toLowerCase()}). Ton message est gardé.`;
}

export const SLACK_HELD_GONE_NOTE = ':information_source: Cette attente n’est plus ouverte — choisis un autre numéro. Ton message est gardé.';
export const SLACK_HELD_DONE_NOTE = ':information_source: Ce message a déjà été traité : envoie-en un nouveau.';
export const SLACK_HELD_NOT_PASSED_NOTE = ':warning: Ton message n’a pas été transmis, il est gardé : choisis à nouveau, ou réponds dans le fil de l’attente.';
