// #1155 — where a ticket's time went, from the journal alone: non-overlapping stage spans from its first start to its merge (or to now), and what was lost. Pure.
//
// THE OVERLAP RULE (one minute, one stage). Before the first candidate the ticket is `writing`, whatever else happens. From then on, when several hold at once, the first of this list counts:
//   1. `corrections`    — the author owes a new head: an order in hand, or changes requested on the current head (a red sent WITH its re-run is not one until the re-run confirms it, #1151)
//   2. `waiting-ticket` — held by another ticket: no PR before its CONNECT, approved (or refused delivery) with an upstream not merged, an open point, parked behind an upstream
//   3. `waiting-ci`     — a CI wait, an automatic re-run, or a head with no run
//   4. `merging`        — approved, only the merge is left
//   5. `review`         — a candidate with no verdict yet
// `unknown` = the journal cannot tell: no `start` event, parked for a person, or the loop had exited. A host pause stays in the stage it interrupted.
import type { LoopEvent } from './fanout-loop-events.ts';

export type Stage = 'writing' | 'review' | 'waiting-ci' | 'corrections' | 'waiting-ticket' | 'merging' | 'unknown';
export const STAGES: readonly Stage[] = ['writing', 'review', 'waiting-ci', 'corrections', 'waiting-ticket', 'merging', 'unknown'];
export const STAGE_LABEL: Record<Stage, string> = { writing: 'writing', review: 'in review', 'waiting-ci': 'waiting for CI', corrections: 'in corrections', 'waiting-ticket': 'waiting on another ticket', merging: 'merging', unknown: 'unknown' };
export const OVERLAP_RULE = 'writing = before the first candidate; then, when stages overlap, one counts: in corrections > waiting on another ticket > waiting for CI > merging > in review';
/** `by` = the ticket a `waiting-ticket` span waited on (absent: the journal does not name it). */
export interface StageSpan { stage: Stage; from: string; to: string; by?: string }

export interface UnsentFinding { id: string; review: number; /** minutes until an order did carry it; null = never */ sentAfterMin: number | null; /** the later review that closed it; null = still open */ closedByReview: number | null }
export interface TicketWalk {
  spans: StageSpan[]; startKnown: boolean; sawHead: boolean; end: 'merged' | 'dropped' | 'open';
  reruns: { red: number; redMs: number; unknown: number };
  unsent: UnsentFinding[];
}

const CI_WAITS = new Set(['ci', 'ciwait', 'cirun', 'ciclaim']);
const AUTHOR_ORDERS = new Set(['corrections', 'sync', 'rebase', 'fix', 'push', 'point', 'contract', 'connect', 'strict']);
/** the kinds whose `head` is the ticket's own candidate (an `order connect` names the UPSTREAM's head, a `recheck` the other ticket's) */
const HEAD_KINDS = new Set(['nominate', 'head', 'pr-open', 'review-brief', 'criteria-ci', 'state', 'record', 'approval-held', 'approval-carried']);
const HEAD_SKIPS = new Set(['no-pr', 'no-approval', 'no-verdict']);
/** delivery refusals that say the approved head's CI is not green */
const CI_REFUSALS = new Set(['ci-red', 'no-checks', 'zero-steps']);
const s = (v: unknown): string => (v === undefined || v === null ? '' : String(v));
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
const followsOf = (v: unknown): string[] => s(v).split(',').map((x) => x.split('=')[0]!.trim()).filter(Boolean);
/** the loop is gone: it exited, or the host's reaper ended a killed one */
const isRunEnd = (e: LoopEvent): boolean => e.kind === 'end' && (e.phase === 'exit' || e.step === 'reaper' || (e.phase === 'release' && e.step === 'finish')); // a crashed loop writes only the release
const isMerge = (e: LoopEvent): boolean => e.kind === 'merge' || (e.kind === 'adopt' && e.reason !== 'branch-twin');

/** The journal in time order, without the lines said again. */
export function ordered(events: readonly LoopEvent[]): LoopEvent[] {
  return events.filter((e) => e.repeat === undefined).map((e, n) => ({ e, n })).sort((a, b) => Date.parse(a.e.ts) - Date.parse(b.e.ts) || a.n - b.n).map((x) => x.e);
}
/** A journal with a PR or a verdict but no wait event at all was written before the loop said its waits: its CI time cannot be told. */
export const tellsCiWaits = (events: readonly LoopEvent[]): boolean => events.some((e) => e.kind === 'stall-wait-start') || !events.some((e) => e.kind === 'pr-open' || e.kind === 'record');

/** Findings recorded to be fixed that no order carried before the run moved on: next review brief or verdict, merge, drop, park, or the loop's end (a paused one resumes). */
function unsentOf(mine: LoopEvent[]): UnsentFinding[] {
  const out: UnsentFinding[] = [];
  mine.forEach((e, i) => {
    if (e.kind !== 'record') return;
    const later = mine.slice(i + 1);
    const closing = later.findIndex((x) => x.kind === 'record' || x.kind === 'review-brief' || x.kind === 'drop' || x.kind === 'park' || isMerge(x) || (isRunEnd(x) && x.exit !== 4));
    if (closing < 0) return; // nothing moved since: the order may still go
    for (const f of list(e.findings)) {
      const [id, , action] = f.split(':');
      if (action !== 'fix' || !id) continue;
      if (later.slice(0, closing).some((x) => x.kind === 'order' && (list(x.findings).includes(id) || list(x.noted).includes(id)))) continue;
      const sent = later.find((x) => x.kind === 'order' && list(x.findings).includes(id));
      const closed = later.find((x) => x.kind === 'record' && list(x.closed).includes(id));
      out.push({ id, review: Number(e.review) || 0, sentAfterMin: sent ? Math.round((Date.parse(sent.ts) - Date.parse(e.ts)) / 6000) / 10 : null, closedByReview: closed ? Number(closed.review) || 0 : null });
    }
  });
  return out;
}

/** One pass over the whole journal for one ticket. `now` closes the last span of an unmerged ticket (default: the journal's last line). */
export function walkTicket(events: readonly LoopEvent[], ticket: string, now?: string): TicketWalk {
  const evs = ordered(events);
  const tellsCi = tellsCiWaits(evs);
  const mine = evs.filter((e) => e.ticket === ticket);
  const first = mine.find((e) => e.kind === 'start') ?? mine[0];
  const reruns = { red: 0, redMs: 0, unknown: 0 };
  if (!first) return { spans: [], startKnown: false, sawHead: false, end: 'open', reruns, unsent: [] };
  const startKnown = first.kind === 'start';
  const startMs = Date.parse(first.ts);

  let head: string | null = null, verdict: 'approve' | 'changes' | null = null, order = false, prOpen = false;
  let rerunning = false, ciMissing = false, notGreen = false, ciOwed = false, held = false, parked = false, parkedUp: string | null = null, down = false;
  let follows: string[] = [], saidHeld = false;
  const upstreams = new Set<string>(); // every ticket the journal says this one builds on: kept across heads (the loop says `upstream-unmerged` once per process)
  let pending: Array<{ at: number; checks: string[]; pr: number; lifted?: boolean }> = [];
  const seen = new Set<string>(), waits = new Set<string>(), mergedTickets = new Set<string>();
  const holds = new Map<string, string | undefined>(); // open point → the ticket on its other side
  const points = new Map<string, { about: string; from: string }>();
  const spans: StageSpan[] = [];
  let cur: { stage: Stage; by?: string; from: string } | null = null;
  let end: TicketWalk['end'] = 'open';
  const close = (to: string): void => { if (cur && Date.parse(to) > Date.parse(cur.from)) spans.push({ stage: cur.stage, from: cur.from, to, ...(cur.by ? { by: cur.by } : {}) }); cur = null; };
  const toRed = (hit: (p: (typeof pending)[number]) => boolean, at: string): void => { pending = pending.filter((p) => { if (!hit(p)) return true; reruns.red++; reruns.redMs += Date.parse(at) - p.at; return false; }); };
  const toGreen = (checks: string[]): void => { // those checks ended green: what is left of a re-run stays pending
    pending = pending.map((p) => ({ ...p, checks: p.checks.filter((c) => !checks.includes(c)) })).filter((p) => p.checks.length > 0);
    rerunning = false; ciOwed = false; notGreen = false;
  };
  const toConfirmed = (checks: string[], at: string): void => { toRed((p) => checks.some((c) => p.checks.includes(c)), at); rerunning = false; ciOwed = true; };
  const newHead = (h: string): void => {
    head = h; seen.add(h); verdict = null; order = false; rerunning = false; ciMissing = false; notGreen = false; ciOwed = false; held = false; parked = false;
    waits.clear(); saidHeld = false; holds.clear();
    reruns.unknown += pending.filter((p) => !p.lifted).length; pending = []; // the re-run of a replaced head: its outcome is never read
  };

  /** The CONNECT the loop sends this ticket later, before any PR: what a candidate with no PR was waiting on. */
  const nextConnect = (i: number): string | null => {
    for (let j = i + 1; j < evs.length; j++) {
      const e = evs[j]!;
      if (e.ticket !== ticket) continue;
      if (e.kind === 'pr-open') return null;
      if (e.kind === 'order' && e.order === 'connect') return s(e.upstream) || null;
    }
    return null;
  };
  const stageNow = (i: number): { stage: Stage; by?: string } => {
    if (down) return { stage: 'unknown' };
    if (parkedUp) return { stage: 'waiting-ticket', by: parkedUp };
    if (parked) return { stage: 'unknown' };
    if (!head) return { stage: startKnown ? 'writing' : 'unknown' };
    if (order || ciOwed || verdict === 'changes') return { stage: 'corrections' };
    if (holds.size) return { stage: 'waiting-ticket', by: [...holds.values()][0] };
    const up = verdict === 'approve' || saidHeld ? [...upstreams].find((u) => !mergedTickets.has(u)) : undefined;
    if (up) return { stage: 'waiting-ticket', by: up };
    if (!prOpen && !verdict) { const on = nextConnect(i) ?? follows.find((u) => !mergedTickets.has(u)); if (on) return { stage: 'waiting-ticket', by: on }; }
    if (tellsCi && (waits.size || rerunning || ciMissing || notGreen)) return { stage: 'waiting-ci' };
    return { stage: verdict === 'approve' ? 'merging' : 'review' };
  };

  for (let i = 0; i < evs.length; i++) {
    const e = evs[i]!;
    const own = e.ticket === ticket && Date.parse(e.ts) >= startMs;
    if (isMerge(e) && e.ticket) mergedTickets.add(e.ticket);
    if (e.kind === 'point-open') points.set(s(e.point), { about: s(e.ticket), from: s(e.from) });
    if (e.kind === 'point-settle' || e.kind === 'point-decide' || (e.kind === 'recheck' && e.reason === 'gone')) holds.delete(s(e.point));
    if (isRunEnd(e)) { down = true; waits.clear(); } // the next loop opens its own waits
    else if (down && typeof e.pass === 'number' && e.kind !== 'end' && e.kind !== 'end-notice') down = false; // a loop runs again
    if (e.kind === 'lift' && e.by === 'ci') { // a blamed check is green again: its re-runs are over (still red here = counted at the next re-run or order)
      pending = pending.map((p) => (!e.check || p.checks.includes(s(e.check)) ? { ...p, lifted: true } : p));
      if (pending.every((p) => p.lifted)) rerunning = false;
    }
    if (e.kind === 'pause' && e.by === 'ci' && (!e.repo || evs.some((x) => x.ticket === ticket && x.repo === e.repo))) toRed((p) => list(e.prs).map(Number).includes(p.pr) && p.checks.includes(s(e.check)), e.ts);

    if (own) {
      const h = e.head ? s(e.head) : '';
      const carries = h && (HEAD_KINDS.has(e.kind) || (e.kind === 'skip' && HEAD_SKIPS.has(e.reason)));
      if (carries && !seen.has(h) && e.kind !== 'approval-carried') newHead(h);
      switch (e.kind) {
        case 'nominate': case 'head': if (e.follows) follows = followsOf(e.follows); if (e.kind === 'head' && e.reason === 'follows-recorded') follows = followsOf(e.upstream); for (const u of [...follows, ...(e.kind === 'head' ? followsOf(e.upstream) : [])]) upstreams.add(u); break;
        case 'pr-open': prOpen = true; break;
        case 'record': if (!h || h === head) { verdict = e.verdict === 'approve' ? 'approve' : 'changes'; held = false; if (verdict === 'approve') order = false; } break; // an approval pays no red CI (`ciOwed`)
        case 'approval-carried': if (h && !seen.has(h)) newHead(h); verdict = 'approve'; break;
        case 'approval-held':
          if (h && h !== head) break;
          if (e.reason === 'open-point') { const p = points.get(s(e.point)); holds.set(s(e.point), p ? (p.from === ticket ? p.about : p.from) || undefined : undefined); }
          else { held = true; verdict = 'changes'; }
          break;
        case 'command':
          if (held && (e.decided || e.settled)) { held = false; verdict = 'approve'; order = false; }
          if (e.status === 'dropped') end = 'dropped';
          break;
        case 'criteria-ci': // the approval waits on its CI proof
          if (e.reason === 'reread-asked') { verdict = null; order = false; ciOwed = false; notGreen = false; }
          else if (e.reason === 'unverifiable') notGreen = true;
          else if (e.reason === 'read' || e.reason === 'verified') notGreen = false;
          break;
        case 'deliver-refused': if (CI_REFUSALS.has(e.reason)) notGreen = true; break;
        case 'order': case 'reorder':
          if (AUTHOR_ORDERS.has(s(e.order))) order = true;
          if (e.order === 'connect' && e.upstream) upstreams.add(s(e.upstream));
          if (e.order === 'ci' && e.reason !== 'ci-red-rerunning') toConfirmed(list(e.checks), e.ts);
          if (e.order === 'ci-flaky') toGreen(list(e.checks));
          break;
        case 'reread': order = false; ciOwed = false; verdict = null; notGreen = false; break;
        case 'skip':
          if (e.reason === 'upstream-unmerged') { saidHeld = true; for (const u of followsOf(e.upstream)) upstreams.add(u); }
          if (e.reason === 'ci-rerun-green') toGreen(list(e.checks));
          if (e.reason === 'ci-red-already-told') toConfirmed(list(e.checks), e.ts); // the re-run confirmed the red the author has
          break;
        case 'stall-wait-start': if (CI_WAITS.has(e.reason)) waits.add(s(e.wait)); break;
        case 'stall-wait-end': waits.delete(s(e.wait)); break;
        case 'ci-rerun': rerunning = true; toRed((p) => list(e.checks).some((c) => p.checks.includes(c)), e.ts); pending.push({ at: Date.parse(e.ts), checks: list(e.checks), pr: Number(e.pr) }); break;
        case 'flaky': toGreen(list(e.checks)); break;
        case 'ci-missing': if (e.reason === 'detected') ciMissing = true; else if (e.reason === 'recovered' || e.reason === 'unrecovered') ciMissing = false; break;
        case 'park':
          if (e.reason === 'ci-same-failure-twice') { toRed((p) => list(e.checks).some((c) => p.checks.includes(c)), e.ts); rerunning = false; }
          if (e.reason === 'upstream-parked') parkedUp = s(e.upstream) || null;
          if (e.reason !== 'upstream-parked' || !parkedUp) parked = true;
          break;
        case 'unpark': parked = false; parkedUp = null; break;
        case 'start': case 'replace': if (e.kind === 'start' || e.role === 'implementer') parked = false; break;
        case 'drop': end = 'dropped'; break;
        default: break;
      }
      if (isMerge(e)) { end = 'merged'; pending = []; }
    }
    if (Date.parse(e.ts) < startMs) continue;
    if (end !== 'open') { close(e.ts); break; }
    const next = stageNow(i);
    const was = cur as { stage: Stage; by?: string } | null;
    if (!was || was.stage !== next.stage || was.by !== next.by) { close(e.ts); cur = { ...next, from: e.ts }; }
  }
  if (end === 'open') { const last = evs.at(-1)!.ts; close(now && Date.parse(now) > Date.parse(last) ? now : last); }
  return { spans, startKnown, sawHead: seen.size > 0, end, reruns, unsent: unsentOf(evs.filter((e) => e.ticket === ticket || isRunEnd(e))) };
}

/** The frozen interface (v1): one ticket's non-overlapping stage spans from start to merge, or to `now` while unmerged. */
export function ticketStages(events: readonly LoopEvent[], ticket: string, now?: string): StageSpan[] {
  return walkTicket(events, ticket, now).spans;
}

// ── the split in minutes ──────────────────────────────────────────────────────────────────────────────────────────
export type StageMinutes = Record<Stage, number | 'unknown'>;
export interface Losses { ciRerunsRed: number; ciRerunsRedMin: number; ciRerunsUnknown: number; unsent: UnsentFinding[]; blockedMin: number; blockedBy: Record<string, number> }
export interface TicketStageSplit { from: string | null; to: string | null; end: 'merged' | 'dropped' | 'open'; startKnown: boolean; /** null = the journal cannot tell start → end */ elapsedMin: number | null; spans: StageSpan[]; minutes: StageMinutes; losses: Losses }
export interface StagesSummary {
  tickets: Record<string, TicketStageSplit>;
  /** ticket-minutes over the run; a stage is `unknown` when no ticket could tell it, `unknownIn` counts the tickets missing from a figure */
  total: { minutes: StageMinutes; elapsedMin: number; unknownIn: Partial<Record<Stage, number>>; losses: Omit<Losses, 'unsent'> & { unsent: Array<UnsentFinding & { ticket: string }> } };
  longestBlocker: { ticket: string; minutes: number; blocked: string[] } | null;
}

/** Tenths of a minute that add up exactly to the total (largest remainder): rounding each part alone would not. */
export function splitTenths(ms: Record<string, number>): Record<string, number> {
  const keys = Object.keys(ms);
  const total = Math.round(keys.reduce((a, k) => a + ms[k]!, 0) / 6000);
  const out: Record<string, number> = Object.fromEntries(keys.map((k) => [k, Math.floor(ms[k]! / 6000)]));
  let left = total - keys.reduce((a, k) => a + out[k]!, 0);
  for (const k of [...keys].sort((a, b) => (ms[b]! % 6000) - (ms[a]! % 6000))) { if (left-- <= 0) break; out[k]!++; }
  return Object.fromEntries(keys.map((k) => [k, out[k]! / 10]));
}
const tenth = (x: number): number => Math.round(x * 10) / 10;

/** `merged` = the tickets the state holds as merged (a journal may have lost their merge line: their end is then unknown, never "now"). */
export function stagesSummary(events: readonly LoopEvent[], tickets: readonly string[], merged: ReadonlySet<string>, now?: string): StagesSummary {
  const evs = ordered(events);
  const tellsCi = tellsCiWaits(evs);
  const out: StagesSummary['tickets'] = {};
  for (const id of tickets) {
    let w = walkTicket(evs, id, now);
    const noMergeLine = w.end === 'open' && merged.has(id);
    if (noMergeLine) { const last = evs.filter((e) => e.ticket === id).at(-1); w = walkTicket(evs.filter((e) => !last || Date.parse(e.ts) <= Date.parse(last.ts)), id); }
    const ms: Record<string, number> = Object.fromEntries(STAGES.map((st) => [st, 0]));
    const byMs: Record<string, number> = {};
    for (const p of w.spans) { const d = Date.parse(p.to) - Date.parse(p.from); ms[p.stage]! += d; if (p.stage === 'waiting-ticket') byMs[p.by ?? '?'] = (byMs[p.by ?? '?'] ?? 0) + d; }
    const minutes = splitTenths(ms) as StageMinutes;
    const started = w.spans.length > 0;
    const blockedMin = minutes['waiting-ticket'] as number; // the split's figure, before any `unknown`
    if (!started) for (const st of STAGES) minutes[st] = 'unknown';
    else {
      // a journal that missed the start or the end of a ticket (or never saw its head) cannot say a stage did not happen
      if (!w.startKnown || noMergeLine || (w.end === 'merged' && !w.sawHead)) for (const st of STAGES) if (st !== 'unknown' && !ms[st]) minutes[st] = 'unknown';
      if (!w.startKnown) minutes.writing = 'unknown';
      if (!tellsCi) minutes['waiting-ci'] = 'unknown';
      if (noMergeLine) minutes.merging = 'unknown';
    }
    // the split per blocker adds up to the waiting-on-another-ticket figure
    const blockedBy = splitTenths(byMs);
    const drift = tenth(blockedMin - Object.values(blockedBy).reduce((a, b) => a + b, 0));
    const big = Object.keys(blockedBy).sort((a, b) => blockedBy[b]! - blockedBy[a]!)[0];
    if (big && drift) blockedBy[big] = tenth(blockedBy[big]! + drift);
    out[id] = {
      from: w.spans[0]?.from ?? null, to: w.spans.at(-1)?.to ?? null, end: noMergeLine ? 'merged' : w.end, startKnown: w.startKnown,
      elapsedMin: started && w.startKnown && !noMergeLine ? Math.round((Date.parse(w.spans.at(-1)!.to) - Date.parse(w.spans[0]!.from)) / 6000) / 10 : null,
      spans: w.spans, minutes, losses: { ciRerunsRed: w.reruns.red, ciRerunsRedMin: tenth(w.reruns.redMs / 60_000), ciRerunsUnknown: w.reruns.unknown, unsent: w.unsent, blockedMin: started ? blockedMin : 0, blockedBy },
    };
  }
  const total: StagesSummary['total'] = { minutes: {} as StageMinutes, elapsedMin: 0, unknownIn: {}, losses: { ciRerunsRed: 0, ciRerunsRedMin: 0, ciRerunsUnknown: 0, unsent: [], blockedMin: 0, blockedBy: {} } };
  const rows = Object.entries(out);
  for (const st of STAGES) {
    const known = rows.flatMap(([, t]) => (t.minutes[st] === 'unknown' ? [] : [t.minutes[st] as number]));
    total.minutes[st] = rows.length && !known.length ? 'unknown' : tenth(known.reduce((a, b) => a + b, 0));
    if (rows.length > known.length) total.unknownIn[st] = rows.length - known.length;
  }
  total.elapsedMin = tenth(STAGES.reduce((a, st) => a + (total.minutes[st] === 'unknown' ? 0 : (total.minutes[st] as number)), 0));
  const blockers = new Map<string, { minutes: number; blocked: string[] }>();
  for (const [id, t] of rows) {
    const L = total.losses, l = t.losses;
    L.ciRerunsRed += l.ciRerunsRed; L.ciRerunsRedMin = tenth(L.ciRerunsRedMin + l.ciRerunsRedMin); L.ciRerunsUnknown += l.ciRerunsUnknown; L.blockedMin = tenth(L.blockedMin + l.blockedMin);
    L.unsent.push(...l.unsent.map((u) => ({ ...u, ticket: id })));
    for (const [by, m] of Object.entries(l.blockedBy)) {
      L.blockedBy[by] = tenth((L.blockedBy[by] ?? 0) + m);
      if (by === '?') continue;
      const b = blockers.get(by) ?? { minutes: 0, blocked: [] };
      blockers.set(by, { minutes: tenth(b.minutes + m), blocked: [...b.blocked, id] });
    }
  }
  const top = [...blockers.entries()].filter(([, b]) => b.minutes > 0).sort(([a, x], [b, y]) => y.minutes - x.minutes || a.localeCompare(b))[0];
  return { tickets: out, total, longestBlocker: top ? { ticket: top[0], ...top[1] } : null };
}

// ── text ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const fig = (v: number | 'unknown'): string => (v === 'unknown' ? 'unknown' : v.toFixed(1));
const stageText = (m: StageMinutes, note: (st: Stage) => string): string => STAGES.filter((st) => st !== 'unknown' || (typeof m.unknown === 'number' && m.unknown > 0)).map((st) => `${STAGE_LABEL[st]} ${fig(m[st])}${note(st)}`).join(' · ');
const unsentText = (u: UnsentFinding, ticket?: string): string => `${ticket ? `${ticket}: ` : ''}${u.id} (review ${u.review}${u.sentAfterMin !== null ? `, sent ${u.sentAfterMin.toFixed(1)} min later` : u.closedByReview !== null ? `, never sent, closed at review ${u.closedByReview}` : ', never sent'})`;
const rerunText = (l: { ciRerunsRed: number; ciRerunsRedMin: number; ciRerunsUnknown: number }): string => `CI re-runs ended red ${l.ciRerunsRed}${l.ciRerunsRed ? ` (${l.ciRerunsRedMin.toFixed(1)} min)` : ''}${l.ciRerunsUnknown ? `, ${l.ciRerunsUnknown} with no readable outcome` : ''}`;
const byText = (by: Record<string, number>): string => Object.entries(by).map(([k, v]) => `${k === '?' ? 'a ticket the journal does not name' : k} ${v.toFixed(1)}`).join(', ');

export function renderTicketStages(t: TicketStageSplit): string[] {
  if (!t.from) return ['stages    unknown — the journal holds no time for this ticket', 'losses    unknown'];
  const span = t.end === 'merged' ? (t.elapsedMin === null && t.startKnown ? 'start → merge unknown (no merge line)' : 'start → merge') : t.end === 'dropped' ? 'start → dropped' : 'start → now (not merged)';
  const total = t.elapsedMin === null ? (t.startKnown ? '' : 'start unknown, ') : `${t.elapsedMin.toFixed(1)} min `;
  const l = t.losses;
  return [
    `stages    ${total}${span}: ${stageText(t.minutes, () => '')}`,
    `losses    ${rerunText(l)} · findings recorded, not sent ${l.unsent.length}${l.unsent.length ? `: ${l.unsent.map((u) => unsentText(u)).join(', ')}` : ''} · blocked by another ticket ${t.minutes['waiting-ticket'] === 'unknown' ? 'unknown' : `${l.blockedMin.toFixed(1)} min`}${Object.keys(l.blockedBy).length ? ` (${byText(l.blockedBy)})` : ''}`,
  ];
}
export function renderRunStages(v: StagesSummary): string[] {
  const T = v.total, n = Object.keys(v.tickets).length;
  const L = [
    `  stages        ticket-minutes over ${n} ticket(s): ${stageText(T.minutes, (st) => (T.unknownIn[st] && T.minutes[st] !== 'unknown' ? ` (unknown for ${T.unknownIn[st]} ticket(s))` : ''))}`,
    `  losses        ${rerunText(T.losses)} · findings recorded, not sent ${T.losses.unsent.length}${T.losses.unsent.length ? `: ${T.losses.unsent.map((u) => unsentText(u, u.ticket)).join(', ')}` : ''} · blocked by another ticket ${T.minutes['waiting-ticket'] === 'unknown' ? 'unknown' : `${T.losses.blockedMin.toFixed(1)} min`}${Object.keys(T.losses.blockedBy).length ? ` (${byText(T.losses.blockedBy)})` : ''}`,
    `  blocker       ${v.longestBlocker ? `${v.longestBlocker.ticket} blocked the others longest: ${v.longestBlocker.minutes.toFixed(1)} min (${v.longestBlocker.blocked.join(', ')})` : 'no ticket waited on another'}`,
    `  overlap rule  ${OVERLAP_RULE}`,
  ];
  return L;
}
