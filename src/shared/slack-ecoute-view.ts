// The écoute Slack as the human sees it (#1079, prototype verdict D): what the host pushes to every view and how each one words it. Pure.

import type { SlackEcoute } from './slack-ecoute.ts';

export interface SlackEcouteView extends SlackEcoute {
  /** `#name` of the channel; the channel id while Slack has not named it. */
  channelName: string;
}

export interface SlackEcouteSnapshot {
  /** Grows with every change, across host restarts: an older pull never overwrites a newer push. */
  rev: number;
  /** Nothing is being heard (Slack off or disconnected): the views turn red. */
  down: boolean;
  ecoutes: SlackEcouteView[];
}

export const newerEcoutes = (cur: SlackEcouteSnapshot | null, next: SlackEcouteSnapshot): SlackEcouteSnapshot => (cur && cur.rev > next.rev ? cur : next);

/** « Alice », « Alice et Bob », « Alice, Bob et Chloé ». */
export function whoText(e: Pick<SlackEcoute, 'awaited'>): string {
  const names = e.awaited.map((a) => a.name);
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} et ${names[names.length - 1]}`;
}

/** « un fil de #produit » for a thread écoute, « #produit » for a whole channel. */
export function placeText(e: Pick<SlackEcouteView, 'channelName' | 'threadTs'>): string {
  return e.threadTs ? `un fil de ${e.channelName}` : e.channelName;
}

/** « depuis 25 min », « depuis 2 h », « depuis 3 j ». */
export function sinceText(openedAt: number, now: number): string {
  const min = Math.max(0, Math.floor((now - openedAt) / 60_000));
  if (min < 1) return 'à l’instant';
  if (min < 60) return `depuis ${min} min`;
  const h = Math.floor(min / 60);
  return h < 48 ? `depuis ${h} h` : `depuis ${Math.floor(h / 24)} j`;
}

export const countText = (n: number): string => (n === 0 ? 'aucune écoute' : `${n} écoute${n > 1 ? 's' : ''}`);

/** The accessible name of a row's mark. */
export function markLabel(list: SlackEcouteView[], down: boolean): string {
  return `${down ? 'Slack coupé — ' : ''}Attend ${list.map(whoText).join(' ; ')}`;
}
