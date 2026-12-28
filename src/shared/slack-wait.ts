// #1138 (spec #1134) — a wait of « T'attend » as Slack sees it: may it be posted, what the message says, and which late reply is a bare
// approval. Pure and Electron-free; the effects are in src/main/slack-wait.ts.
import type { HumanWait } from './human-waits.ts';
import type { SlackBotSettings } from './slack-bot.ts';
import { MISSED_WAIT_LINE } from './wait-figures.ts';
import { escapeSlackText, mobileSlackLink, slackMrkdwnFrom } from './slack-core.ts';
import type { RepoEntry } from './types.ts';

/** How much of the agent's message one Slack message carries, converted: `chat.update` (the « Répondu » mark) refuses a text over 4,000. */
export const SLACK_WAIT_PART = 3200;

/** How much of a gate's question is shown: its reply rules on it. */
export const SLACK_GATE_QUESTION_MAX = 3000;

/** The kinds posted by `slack-wait.ts`. A formal question and a permission are posted by the question bridge (#1081), which reads their answer. */
export const WAIT_THREAD_KINDS: ReadonlySet<HumanWait['kind']> = new Set(['words', 'stopped', 'gate']);

/** May this wait be posted? The messages are on (bot, global switch, the workspace's repo), the wait is a sure one, and no fil lié
 *  asks already. Every kind passes here (#1139); WHEN it goes is `decideWaitSend`'s. */
export function shouldPostWait(i: {
  wait: Pick<HumanWait, 'kind' | 'sure' | 'line'>;
  settings: Pick<SlackBotSettings, 'enabled' | 'slackUserId' | 'waitMessages'>;
  /** The workspace's registered repo; undefined = none (a scratch workspace): the global switch alone decides. */
  repo: Pick<RepoEntry, 'slackWaitMessages'> | undefined;
  hasLinkedThread: boolean;
}): boolean {
  return (
    i.settings.enabled &&
    !!i.settings.slackUserId &&
    i.settings.waitMessages === true &&
    i.repo?.slackWaitMessages !== false &&
    i.wait.sure &&
    // « Il m'attendait » (#1137): opened by the human, no model was sure of anything.
    i.wait.line !== MISSED_WAIT_LINE &&
    !i.hasLinkedThread
  );
}

const FENCE = /^ {0,3}```/;
const fits = (md: string, max = SLACK_WAIT_PART): boolean => slackMrkdwnFrom(md).length <= max;

/** The agent's whole message in parts of at most {@link SLACK_WAIT_PART} converted characters, cut between paragraphs, else lines, else
 *  words. A code block cut in two is closed, then opened again. */
export function slackWaitParts(message: string): string[] {
  const parts: string[] = [];
  let cur: string[] = [];
  const open = (lines: string[]): boolean => lines.filter((l) => FENCE.test(l)).length % 2 === 1;
  const close = (lines: string[]): string => [...lines, ...(open(lines) ? ['```'] : [])].join('\n');
  const flush = (): void => {
    const blank = cur.lastIndexOf('');
    const paragraphs = cur.slice(0, Math.max(blank, 0));
    const head = !open(cur) && !open(paragraphs) && paragraphs.join('\n').length > SLACK_WAIT_PART / 2 ? paragraphs : cur;
    if (head.join('').trim()) parts.push(close(head).trim());
    cur = [...(open(head) ? ['```'] : []), ...cur.slice(head.length)];
  };
  // A line too long for one message on its own: cut at a space, never inside a surrogate pair.
  const pieces = (line: string): string[] => (fits(line, SLACK_WAIT_PART - 100) ? [line] : (line.match(/[^]{1,600}(?=\s|$)|[^]{1,600}/gu) ?? []));
  for (const piece of message.replace(/\r\n?/g, '\n').trim().split('\n').flatMap(pieces)) {
    // Twice: the first cut may leave the last paragraph behind.
    for (let n = 0; n < 2 && cur.length && !fits(close([...cur, piece])); n++) flush();
    cur.push(piece);
  }
  if (cur.join('').trim()) parts.push(close(cur).trim());
  return parts;
}

/** The message, after the workspace name (`formatSlackOwnerThread`): what is expected, the agent's message, the link to Orchestra (when
 *  there is an https base to link to) and « Réponds dans ce fil ». `rest` = what does not fit, to post in the thread, in order. */
export function formatSlackWait(i: { line: string; question?: string; lastMessage: string | undefined; workspaceId: string; mobileBase: string; changed?: boolean }): { text: string; rest: string[] } {
  const asked = i.question?.trim();
  const line = asked ? 'Décision demandée' : escapeSlackText(i.line.replace(/\s+/g, ' ').trim());
  const whole = !asked ? [] : [escapeSlackText(asked.slice(0, SLACK_GATE_QUESTION_MAX)) + (asked.length > SLACK_GATE_QUESTION_MAX ? '…\n_Question coupée : la suite est dans Orchestra._' : '')];
  const [first, ...rest] = slackWaitParts(i.lastMessage ?? '').map(slackMrkdwnFrom);
  const link = mobileSlackLink(i.mobileBase, i.workspaceId);
  const text = [`:hourglass_flowing_sand: ${i.changed ? 'La demande a changé : ' : ''}*${line}*`, ...whole, ...(first ? [first] : []), `${rest.length ? '_La suite est dans ce fil._ · ' : ''}_Réponds dans ce fil._${link ? ` · ${link}` : ''}`].join('\n\n');
  return { text, rest };
}

const APPROVAL_CORE = new Set(['ok', 'okay', 'okey', 'oki', 'k', 'oui', 'ouais', 'yes', 'yep', 'yeah', 'go', 'send', 'envoie', 'vasy', 'allez', 'approved', 'approve', 'lgtm', 'valide', 'valid', 'parfait', 'nickel', 'daccord', 'dac', 'cestbon', 'ship', 'sure', 'fonce', 'banco', 'approuve', 'proceed', '+1', 'confirme', 'confirmed', 'entendu', 'carrement', 'autorise', 'autoriser', 'allow']); // the last three: what `parseSlackPermission` takes as yes
const APPROVAL_FILLER = new Set(['it', 'ahead', 'merci', 'thanks', 'stp', 'please', 'svp', 'alors', 'then', 'tres', 'bien', 'super', 'top', 'for', 'me', 'je', 'cest', 'pour', 'moi', 'le', 'la', 'les', 'y']);
const APPROVAL_EMOJI = /^(?:\+1|thumbsup|white_check_mark|heavy_check_mark|ok_hand|rocket)$/;
/** Says nothing either way: dropped, and no approval on its own. */
const SMILE_EMOJI = /^(?:slightly_smiling_face|smile|smiley|blush|grinning|wink|pray|tada|raised_hands|clap|muscle|fire|heart)$/;

/** A reply that only approves (« ok », « oui », « go », « send ok »…): every word of it says yes. Anything more is a message. */
export function isBareApproval(text: string): boolean {
  let t = text
    .replace(/<@[A-Z0-9]+(?:\|[^>]*)?>/g, ' ')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[’']/g, '')
    .replace(/\bvas[\s-]+y\b/g, 'vasy')
    .replace(/\bcest bon\b/g, 'cestbon')
    .replace(/\bca (?:marche|roule|me va)\b/g, 'ok')
    .replace(/\bbien sur\b/g, 'oui')
    .replace(/\bdo it\b/g, 'go')
    .replace(/\bcest parti\b/g, 'ok')
    .replace(/\bfais[\s-]+le\b/g, 'go')
    .replace(/[:;]-?\)/g, ' ');
  let emoji = false;
  t = t
    .replace(/:([a-z0-9_+-]+?)(?:::skin-tone-\d)?:/g, (all, name: string) => (APPROVAL_EMOJI.test(name) ? ((emoji = true), ' ') : SMILE_EMOJI.test(name) ? ' ' : all))
    .replace(/[\u{1F44D}\u{2705}\u{1F44C}\u{1F680}\u{2714}]/gu, () => ((emoji = true), ' '))
    .replace(/[\u{1F600}\u{1F601}\u{1F604}\u{1F609}\u{1F60A}\u{1F642}\u{1F64F}\u{1F389}\u{1F64C}\u{1F44F}\u{1F4AA}\u{1F525}\u{2764}\u{1F3FB}-\u{1F3FF}\u{FE0F}]/gu, '');
  const words = t.split(/[\s.,;!…()-]+/).filter(Boolean);
  if (!words.length) return emoji;
  return words.every((w) => APPROVAL_CORE.has(w) || APPROVAL_FILLER.has(w)) && (emoji || words.some((w) => APPROVAL_CORE.has(w)));
}

/** Told in a settled thread instead of passing a bare approval on. */
export const SLACK_WAIT_SETTLED_NOTE = ':information_source: Cette attente est déjà réglée — ton accord n’est pas transmis à l’agent. Écris ce que tu approuves si tu veux le lui envoyer.';
/** Told when a bare approval was written for a request the thread no longer shows. */
export const SLACK_WAIT_CHANGED_NOTE = ':information_source: La demande de cet agent a changé depuis ce message — ton accord n’est pas transmis. Réponds à la demande à jour, ou écris ce que tu approuves.';
/** Told when the thread's workspace no longer exists. */
export const SLACK_WAIT_GONE_NOTE = ':information_source: Cet agent n’existe plus — ton message n’est transmis à personne.';
