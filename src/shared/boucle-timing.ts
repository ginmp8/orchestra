// How long a Boucle took and where its tickets' time went — a pure fold of the run journal (events.jsonl) beside `noagent-pane.ts`'s board. Wall clock: a loop stopped then led again counts its stop.
// Prototype: branch prototype/boucle-duration.

/** `wait` = nominated, no reviewer on it yet (its CI, or the ticket it is behind). `fix` lasts until the reviewer is on the corrected head, so it holds that head's CI. */
export type TimingPhase = 'impl' | 'wait' | 'review' | 'fix' | 'merge';
export const TIMING_PHASES: readonly TimingPhase[] = ['impl', 'wait', 'review', 'fix', 'merge'];

export interface TimingSegment { phase: TimingPhase; from: string; /** null = still in it */ to: string | null }
export interface TicketTiming { start: string; /** merged / parked / dropped; null = open */ end: string | null; segments: TimingSegment[] }
export interface BoucleTiming {
  /** The run's first event; a Boucle différée starts at its release, not when it began to wait. */
  start: string | null;
  /** The journal's newest event: the end of a run that never said one. */
  last: string | null;
  tickets: Record<string, TicketTiming>;
}
/** One earlier Boucle, for comparison. */
export interface PastBoucle { id: string; start: string; ms: number; tickets: number; merged: number }

export const emptyTiming = (): BoucleTiming => ({ start: null, last: null, tickets: {} });

interface Ev { kind?: unknown; ts?: unknown; ticket?: unknown; reason?: unknown; verdict?: unknown; status?: unknown; phase?: unknown }

/** Fold ONE journal event (mutates `t`). */
export function foldTiming(t: BoucleTiming, e: Ev): void {
  const ts = typeof e.ts === 'string' && Number.isFinite(Date.parse(e.ts)) ? e.ts : '';
  if (!ts) return;
  if (e.kind === 'plan' && e.reason === 'state-initialised') { t.tickets = {}; t.start = ts; }
  if (e.kind === 'deferred' && e.phase === 'release') t.start = ts;
  t.start ??= ts;
  t.last = ts;
  const id = typeof e.ticket === 'string' ? e.ticket : '';
  if (!id) return;
  const x = t.tickets[id];
  const to = (phase: TimingPhase): void => {
    if (!x || x.end) return;
    const cur = x.segments[x.segments.length - 1];
    if (cur.phase === phase) return;
    cur.to = ts;
    x.segments.push({ phase, from: ts, to: null });
  };
  const close = (): void => {
    if (!x || x.end) return;
    x.segments[x.segments.length - 1].to = ts;
    x.end = ts;
  };
  switch (e.kind) {
    case 'start': // a respawned implementer journals `start` again: the ticket goes on
      if (!x) t.tickets[id] = { start: ts, end: null, segments: [{ phase: 'impl', from: ts, to: null }] };
      return;
    case 'nominate': // the loop re-journals it on later heads: only the first ends the implementation
      if (x?.segments[x.segments.length - 1].phase === 'impl') to('wait');
      return;
    case 'review-brief': to('review'); return;
    case 'record': to(e.verdict === 'approve' ? 'merge' : 'fix'); return;
    case 'adopt': if (e.reason === 'merged-on-forge' || e.reason === 'merged-outside-the-loop' || e.reason === 'reconcile-verb') close(); return;
    case 'command': if (e.status === 'merged' || e.status === 'dropped') close(); return;
    case 'merge': case 'park': case 'drop': close(); return;
    case 'unpark': case 'reopen': // the parked time stays a hole between two segments
      if (x?.end && e.reason !== 'refused') { x.end = null; x.segments.push({ phase: 'impl', from: ts, to: null }); }
      return;
    default:
  }
}

const ms = (iso: string): number => Date.parse(iso);

/** The end of the run on the clock: the end the journal said, else now while it runs, else its newest event. */
export function timingEnd(t: BoucleTiming, o: { endedAt: string | null; running: boolean; now: string }): string | null {
  return o.endedAt ?? (o.running ? o.now : t.last);
}

/** Milliseconds from one time to another, never negative. */
export const between = (from: string, to: string): number => Math.max(0, ms(to) - ms(from));

/** Share of all the tickets' time spent in each phase (0–1, all 0 when no ticket started). */
export function phaseShares(t: BoucleTiming, end: string): Record<TimingPhase, number> {
  const sum: Record<TimingPhase, number> = { impl: 0, wait: 0, review: 0, fix: 0, merge: 0 };
  for (const x of Object.values(t.tickets)) for (const s of x.segments) sum[s.phase] += between(s.from, s.to ?? end);
  const all = TIMING_PHASES.reduce((n, p) => n + sum[p], 0);
  if (all > 0) for (const p of TIMING_PHASES) sum[p] /= all;
  return sum;
}

export function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2;
}

/** Axis marks in minutes from 0: at most 7, on a round step, none so close to the right edge that its label would leave the axis. */
export function axisTicks(spanMs: number): number[] {
  const min = spanMs / 60000;
  const step = [1, 5, 10, 15, 30, 60, 120, 240, 480, 1440].find((m) => min / m <= 7) ?? Math.ceil(min / 7 / 1440) * 1440;
  const out = [0];
  for (let m = step; m < min * 0.94; m += step) out.push(m);
  return out;
}

/** `40 s` / `12 min` / `2 h 39` / `1 d 03 h`. */
export function took(msValue: number): string {
  const s = Math.max(0, Math.round(msValue / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ${String(m % 60).padStart(2, '0')}` : `${Math.floor(h / 24)} d ${String(h % 24).padStart(2, '0')} h`;
}
