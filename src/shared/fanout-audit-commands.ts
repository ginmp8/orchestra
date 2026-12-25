// #1156 — what `fanout audit` says of the recorded commands: per ticket and stage the minutes in tests and checks and the minutes waiting, and the longest commands of each class. Pure over the records and the stage spans.
// No minute is counted twice: overlapping commands are merged, and a moment that is both a check and a wait (a sleep over a background test) counts as the check.
import { CHECK_CLASSES, COMMAND_CLASSES, type CommandClass } from './fanout-command-class.ts';
import type { CommandExit, CommandRecord, MemberRole } from './fanout-commands.ts';

/** One stage span of a ticket (`ticketStages`, #1155). */
export interface CommandStageSpan { stage: string; from: string | number; to: string | number }
export interface StageCost { stage: string; /** null = not measured: the member of this stage has no record up to its end */ checksMs: number | null; waitMs: number | null }
export interface LongCommand { ms: number; role: MemberRole; exit: CommandExit }
export interface TicketCommands {
  /** false = no command of this ticket was recorded: nothing below is a measure */
  measured: boolean;
  checksMs: number | null; waitMs: number | null;
  /** null = the stage split is not available */
  stages: StageCost[] | null;
  longest: Partial<Record<CommandClass, LongCommand[]>>;
  /** commands with no duration, by exit state (`background`, `unfinished`) */
  untimed: Record<string, number>;
}
export interface CommandSummary { /** false = the run has no command record at all */ recorded: boolean; checksMs: number | null; waitMs: number | null; measuredTickets: number; tickets: Record<string, TicketCommands> }

type Interval = [number, number];
const time = (v: string | number): number => (typeof v === 'number' ? v : Date.parse(v));
/** The length of the union of `xs` cut to [from, to]. */
function covered(xs: Interval[], from: number, to: number): number {
  let total = 0, end = from;
  for (const [a, b] of [...xs].sort((x, y) => x[0] - y[0])) {
    const lo = Math.max(a, end), hi = Math.min(b, to);
    if (hi > lo) { total += hi - lo; end = hi; }
  }
  return total;
}
/** Who works in a stage: its member's commands are what measures it. Another stage is measured by either. */
const OWNER: Record<string, MemberRole> = { writing: 'implementer', corrections: 'implementer', review: 'reviewer' };

export function ticketCommands(records: CommandRecord[], spans: CommandStageSpan[] | null): TicketCommands {
  const timed = records.filter((r) => r.ms !== null);
  const interval = (r: CommandRecord): Interval => [Date.parse(r.at), Date.parse(r.at) + r.ms!];
  const checks = timed.filter((r) => CHECK_CLASSES.includes(r.cls)).map(interval);
  const busy = [...checks, ...timed.filter((r) => r.cls === 'wait').map(interval)];
  const cost = (from: number, to: number): { checksMs: number; waitMs: number } => { const c = covered(checks, from, to); return { checksMs: c, waitMs: covered(busy, from, to) - c }; };
  const all = cost(-Infinity, Infinity);
  const measured = timed.length > 0; // a command with no duration measures nothing: never 0 from it alone
  let stages: StageCost[] | null = null;
  if (spans) {
    const byStage = new Map<string, StageCost>();
    for (const s of spans) {
      const from = time(s.from), to = time(s.to);
      const row = byStage.get(s.stage) ?? { stage: s.stage, checksMs: null, waitMs: null };
      byStage.set(s.stage, row);
      if (!timed.some((r) => (!OWNER[s.stage] || r.role === OWNER[s.stage]) && Date.parse(r.at) <= to)) continue;
      const c = cost(from, to);
      row.checksMs = (row.checksMs ?? 0) + c.checksMs;
      row.waitMs = (row.waitMs ?? 0) + c.waitMs;
    }
    stages = [...byStage.values()];
  }
  const longest: TicketCommands['longest'] = {};
  for (const cls of COMMAND_CLASSES) {
    const top = timed.filter((r) => r.cls === cls).sort((a, b) => b.ms! - a.ms!).slice(0, 3);
    if (top.length) longest[cls] = top.map((r) => ({ ms: r.ms!, role: r.role, exit: r.exit }));
  }
  const untimed: Record<string, number> = {};
  for (const r of records) if (r.ms === null) untimed[r.exit] = (untimed[r.exit] ?? 0) + 1;
  return { measured, checksMs: measured ? all.checksMs : null, waitMs: measured ? all.waitMs : null, stages, longest, untimed };
}

/** `records` null = the run was not recorded (a run older than the record, or one whose members ran no command). */
export function commandSummary(records: CommandRecord[] | null, tickets: string[], stagesOf: (ticket: string) => CommandStageSpan[] | null): CommandSummary {
  const out: CommandSummary = { recorded: records !== null, checksMs: null, waitMs: null, measuredTickets: 0, tickets: {} };
  for (const id of tickets) {
    const t = ticketCommands((records ?? []).filter((r) => r.ticket === id), stagesOf(id));
    out.tickets[id] = t;
    if (!t.measured) continue;
    out.measuredTickets++;
    out.checksMs = (out.checksMs ?? 0) + t.checksMs!;
    out.waitMs = (out.waitMs ?? 0) + t.waitMs!;
  }
  return out;
}

const NOT_MEASURED = 'not measured';
const min = (ms: number): string => `${(ms / 60_000).toFixed(1)} min`;
const pair = (c: { checksMs: number | null; waitMs: number | null }): string => (c.checksMs === null ? NOT_MEASURED : `tests and checks ${min(c.checksMs)}, waiting ${min(c.waitMs!)}`);

/** The lines of one ticket, under its timeline. */
export function renderTicketCommands(t: TicketCommands): string[] {
  const L = [`commands: ${t.measured ? pair(t) : NOT_MEASURED}`];
  for (const s of t.measured ? (t.stages ?? []) : []) L.push(`  ${s.stage.padEnd(15)} ${pair(s)}`);
  const longest = Object.entries(t.longest).map(([cls, xs]) => `${cls} ${xs!.map((x) => `${min(x.ms)} (${x.role}${x.exit === 'ok' ? '' : `, ${x.exit}`})`).join(' · ')}`);
  if (longest.length) L.push(`  longest         ${longest.join(' | ')}`);
  if (Object.keys(t.untimed).length) L.push(`  not timed       ${Object.entries(t.untimed).map(([k, v]) => `${v} ${k}`).join(', ')}`);
  return L;
}

/** The line of the run summary. */
export function renderCommandTotals(s: CommandSummary): string {
  const n = Object.keys(s.tickets).length;
  return `  commands      ${s.checksMs === null ? NOT_MEASURED : `${pair(s)} over ${s.measuredTickets} of ${n} ticket(s)${s.measuredTickets < n ? ' (the others: not measured)' : ''}`}`;
}
