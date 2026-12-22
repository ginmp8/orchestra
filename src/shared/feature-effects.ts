// #1048 — did a mécanisme's firing have its effect? Pure rules (spec #1044 § Effects); the store and the timers are in main/feature-mechanisms.ts / main/feature-watch.ts.

export const MECHANISM_WINDOW_MS = 10 * 60_000;

/** The 11 mécanismes. `feature` = its id in FEATURE_CATALOGUE (#1045). */
export const MECHANISMS = {
  veille: { feature: 'veille', rule: 'comeback' },
  reveil: { feature: 'reveil', rule: 'react' },
  relance: { feature: 'relance', rule: 'react' },
  vagueEndormie: { feature: 'vague-endormie', rule: 'active' },
  reprise: { feature: 'reprise-automatique', rule: 'goes-on' },
  quotaResume: { feature: 'quota-limit-resume', rule: 'goes-on' },
  avisFin: { feature: 'avis-de-fin-de-boucle', rule: 'read' },
  // filets de sécurité: counted, never judged
  admission: { feature: 'admission-memory-pause', rule: 'none' },
  plafond: { feature: 'plafond-memoire', rule: 'none' },
  dockerLimits: { feature: 'docker-limits', rule: 'none' },
  restarts: { feature: 'automatic-restarts-cleanups', rule: 'none' },
} as const;

export type MechanismKind = keyof typeof MECHANISMS;
export type EffectRule = (typeof MECHANISMS)[MechanismKind]['rule'];
export type FiringOutcome = 'effect' | 'no-effect' | 'unknown';

export type Observation =
  | { t: 'turn-start'; ws: string }
  | { t: 'action'; ws: string }
  | { t: 'turn-end'; ws: string; result: 'ok' | 'error' | 'interrupted' }
  | { t: 'limit'; ws: string; account: string | null };

export interface WatchSpec {
  /** Workspaces whose behaviour is judged. Held in memory only: the store never sees an id. */
  subjects?: Iterable<string>;
  /** `goes-on`: the accounts whose limit is « the same limit ». */
  accounts?: Iterable<string | null>;
  /** `read`: has the recipient read it? */
  isRead?: () => boolean;
}

export interface WatchState {
  rule: EffectRule;
  at: number;
  subjects: Set<string>;
  accounts: Set<string | null>;
  isRead?: () => boolean;
  /** A turn of a subject started since the firing. */
  turn: boolean;
}

export const newWatch = (rule: EffectRule, at: number, spec: WatchSpec = {}): WatchState => ({
  rule,
  at,
  subjects: new Set(spec.subjects ?? []),
  accounts: new Set(spec.accounts ?? []),
  isRead: spec.isRead,
  turn: false,
});

/** Feed one observation; returns the outcome once decided, else null. */
export function observe(w: WatchState, o: Observation): FiringOutcome | null {
  if (w.rule === 'goes-on' && o.t === 'limit') return w.subjects.has(o.ws) || w.accounts.has(o.account) ? 'no-effect' : null;
  if (!w.subjects.has(o.ws)) return null;
  if (w.rule === 'react') {
    if (o.t === 'turn-start') w.turn = true;
    return o.t === 'action' && w.turn ? 'effect' : null;
  }
  if (w.rule === 'active') return o.t === 'turn-start' || o.t === 'action' ? 'effect' : null;
  if (w.rule === 'comeback') {
    if (o.t === 'limit') return 'no-effect';
    return o.t === 'turn-end' && o.result !== 'interrupted' ? (o.result === 'ok' ? 'effect' : 'no-effect') : null;
  }
  if (w.rule === 'goes-on') {
    if (o.t === 'turn-start') w.turn = true;
    if (o.t === 'turn-end' && w.turn && o.result !== 'interrupted') return o.result === 'ok' ? 'effect' : 'no-effect';
  }
  return null;
}

/** The window's end (and the read poll). null = still open. */
export function expire(w: WatchState, now: number): FiringOutcome | null {
  if (w.rule === 'read') return w.isRead?.() ? 'effect' : null;
  if (w.rule === 'comeback' || now - w.at < MECHANISM_WINDOW_MS) return null;
  return w.rule === 'goes-on' && w.turn ? 'effect' : 'no-effect';
}
