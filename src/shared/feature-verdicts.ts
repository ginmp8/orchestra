// The verdicts of `orchestra feature report` (#1049, spec #1044): first match wins.

export const VERDICTS = ['safety-net', 'improve', 'too-early', 'remove-candidate', 'ok'] as const;
export type Verdict = (typeof VERDICTS)[number];

export interface Judgement {
  verdict: Verdict;
  rule: string;
}

export interface VerdictFacts {
  safetyNet: boolean;
  mechanism: boolean;
  /** Days of REAL counting; undefined when it never started. */
  countedDays: number | undefined;
  /** A recorded gap inside the 90-day window. */
  gapInWindow: boolean;
  /** 90-day emplois by outcome, counted ones only. */
  ok: number;
  refused: number;
  failed: number;
  /** 90-day rebuilt emplois: proof of use, never part of the clock or of a rate. */
  rebuilt: number;
  /** 90-day firings of a mécanisme; pending and unknown are in neither figure. */
  firings?: { total: number; effect: number; noEffect: number };
  /** Median duration of the last 30 days and of the 30 days before. */
  medianMs?: { last30: number | undefined; before30: number | undefined };
}

export const WINDOW_DAYS = 90;
const MIN_SAMPLE = 10;
const BAD_SHARE = 0.2;
const SLOW_MS = 1000;

/** `bad / n > 20 %` on at least 10, in integers so that 2/10 is exactly not over. */
function overShare(bad: number, n: number): boolean {
  return n >= MIN_SAMPLE && bad > n * BAD_SHARE;
}

function improveRule(f: VerdictFacts): string | undefined {
  if (f.mechanism) {
    const effect = f.firings?.effect ?? 0;
    const noEffect = f.firings?.noEffect ?? 0;
    if (overShare(noEffect, effect + noEffect)) {
      return `${noEffect} of ${effect + noEffect} firings without effect in ${WINDOW_DAYS} days (more than 20 % of at least ${MIN_SAMPLE})`;
    }
    return undefined;
  }
  const bad = f.refused + f.failed;
  const n = f.ok + bad;
  if (overShare(bad, n)) {
    return `${bad} of ${n} emplois refused or failed in ${WINDOW_DAYS} days (more than 20 % of at least ${MIN_SAMPLE})`;
  }
  const last = f.medianMs?.last30;
  const before = f.medianMs?.before30;
  if (last !== undefined && before !== undefined && last > SLOW_MS && last >= 2 * before) {
    return `30-day median ${seconds(last)}, at least twice the ${seconds(before)} of the 30 days before and above 1 s`;
  }
  return undefined;
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

export function judgeFeature(f: VerdictFacts): Judgement {
  if (f.safetyNet) return { verdict: 'safety-net', rule: 'filet de sécurité: firings shown, never judged' };

  const improve = improveRule(f);
  if (improve) return { verdict: 'improve', rule: improve };

  if (f.countedDays === undefined || f.countedDays < WINDOW_DAYS) {
    return { verdict: 'too-early', rule: `counted for ${f.countedDays ?? 0} days, less than ${WINDOW_DAYS}` };
  }
  if (f.gapInWindow) return { verdict: 'too-early', rule: `a gap in the counting inside the last ${WINDOW_DAYS} days` };

  const uses = f.mechanism ? (f.firings?.total ?? 0) : f.ok + f.refused + f.failed + f.rebuilt;
  if (uses === 0) {
    return { verdict: 'remove-candidate', rule: `no ${f.mechanism ? 'firing' : 'emploi'} in ${WINDOW_DAYS} days` };
  }
  return { verdict: 'ok', rule: 'none of the other rules applies' };
}
