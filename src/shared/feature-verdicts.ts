// The verdicts of `orchestra feature report` (#1049, spec #1044): first match wins.
import type { Feature } from './feature-catalogue.ts';
import { buildFeatureReport, dayOf, daysBefore, durationBucket, type FeatureReport, type FeatureReportRow, type FeatureStoreRows } from './feature-report.ts';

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
  /** 90-day emplois by outcome, counted ones only; abandons are not emplois. */
  ok: number;
  refused: number;
  failed: number;
  /** 90-day rebuilt emplois: proof of use, never part of the clock or of a rate. */
  rebuilt: number;
  /** 90-day firings of a mécanisme; pending and unknown are in neither figure. */
  firings?: { total: number; effect: number; noEffect: number };
  /** Median duration of the last 30 days and of the 30 days before, as the store's histogram reads it. */
  medianMs?: { last30: number | undefined; before30: number | undefined };
}

export const WINDOW_DAYS = 90;
const MIN_SAMPLE = 10;
const BAD_SHARE = 0.2;
const SLOW_MS = 1000;
/** A doubling in histogram buckets: rounded bucket medians (790 / 1579 for 800 / 1700 ms) miss a ×2 by one ms. */
const DOUBLED_BUCKETS = durationBucket(2);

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
  if (last !== undefined && before !== undefined && last > SLOW_MS && durationBucket(last) - durationBucket(before) >= DOUBLED_BUCKETS) {
    return `30-day median ${Math.round(last)} ms, above 1 s and at least twice the ${Math.round(before)} ms of the 30 days before`;
  }
  return undefined;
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

/** A report row once 1048's figures are on it (mécanismes only). */
type FiringRow = FeatureReportRow & { figures?: { '90'?: { firings: number; effect: number; noEffect: number } } };

export type JudgedRow = FeatureReportRow & Judgement;
export type JudgedReport = Omit<FeatureReport, 'features'> & { features: JudgedRow[] };

const DAY_MS = 86_400_000;

function factsOf(row: FiringRow, before: FeatureReportRow, report: FeatureReport, now: number): VerdictFacts {
  const w = row.windows[90];
  const first = daysBefore(now, WINDOW_DAYS - 1);
  const firings = row.figures?.['90'];
  return {
    safetyNet: row.safetyNet,
    mechanism: row.mechanism,
    countedDays: row.countedSince === null ? undefined : Math.round((Date.parse(dayOf(now)) - Date.parse(row.countedSince)) / DAY_MS),
    gapInWindow: report.unreadable === true || report.gaps.some((d) => d >= first && d <= dayOf(now)),
    ok: w.ok,
    refused: w.refused,
    failed: w.failed,
    rebuilt: w.rebuilt,
    firings: firings && { total: firings.firings, effect: firings.effect, noEffect: firings.noEffect },
    medianMs: { last30: row.windows[30].durations.medianMs ?? undefined, before30: before.windows[30].durations.medianMs ?? undefined },
  };
}

/** `buildFeatureReport`, each row with its verdict and the rule that gave it. */
export function buildJudgedReport(rows: FeatureStoreRows, catalogue: readonly Feature[], now: number): JudgedReport {
  const report = buildFeatureReport(rows, catalogue, now);
  // the same report as of 30 days ago: its 30-day window is « the 30 days before »
  const before = buildFeatureReport(rows, catalogue, now - 30 * DAY_MS);
  return { ...report, features: report.features.map((row, i) => ({ ...row, ...judgeFeature(factsOf(row, before.features[i], report, now)) })) };
}
