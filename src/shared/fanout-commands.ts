// #1156 — what the shell commands of a Boucle member cost: one JSON line per command in `<fanout dir>/<run>/commands.jsonl` (start, duration, class, exit state — never the command text). Its own file, not events.jsonl:
// the loop wakes on a member's journal line (#823), and a command is not news. Pure tracker over the session's events + the file. Written by the host (src/main/member-commands.ts), read by `fanout audit`.
import fs from 'node:fs';
import path from 'node:path';
import { classifyCommand, COMMAND_CLASSES, type CommandClass } from './fanout-command-class.ts';
import { stateFile } from './fanout-state.ts';

export const COMMAND_EXITS = ['ok', 'failed', 'interrupted', 'background', 'unfinished'] as const;
export type CommandExit = (typeof COMMAND_EXITS)[number];
export type MemberRole = 'implementer' | 'reviewer';
/** What the tracker knows of one command: `ms` null = not measured (still in the background, or the session ended under it). `bg` = it ran in the background. */
export interface CommandRun { id: string; at: string; ms: number | null; cls: CommandClass; exit: CommandExit; bg?: true }
export interface CommandRecord extends CommandRun { ticket: string; role: MemberRole; ws: string }

/** The fields of a session event the tracker reads (a subset of `AgentEvent`). */
export interface CommandEvent {
  type: string; toolUseId?: string | null; name?: string; input?: Record<string, unknown>; content?: unknown; isError?: boolean; nonExecutionKind?: string | null;
  stopReason?: string | null; /** the assistant message (and sub-agent) a `tool-use` came in: its calls run one after the other */ batch?: string; kind?: string; taskId?: string; status?: string | null;
}
interface Open { cls: CommandClass; startedAt: number; bg: boolean; batch?: string; done?: CommandExit }

/** The call never ran: nothing to time. */
const NEVER_RAN = new Set(['user-rejected', 'permission-rule', 'automode-blocked', 'automode-unavailable', 'automode-parsing-error']);
/** The CLI's own line when a command went to the background. A timed-out one keeps what it had printed, so the line may come after it. */
const BACKGROUNDED = /^Command (running in background with ID: |was manually backgrounded |[^\n]{0,80}moved to the background \(ID: )/m;
/** A call the human stopped mid-run: the CLI words it, and tags it, like a refusal. */
const STOPPED_RUNNING = /^The user doesn't want to proceed[\s\S]*stopped while running/;
const INTERRUPTED = /^\[Request interrupted by user/;
const resultText = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((b) => (b && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : '')).join('\n') : '';
const exitOfTask = (status: string): CommandExit => (status === 'completed' ? 'ok' : status === 'failed' ? 'failed' : 'interrupted');
const CAP = 200;

/** One session's shell commands: feed it the session's events, it returns the commands that have something to record. A background command is returned twice — at its launch (no duration) and at its end — under one `id`. */
export function createCommandTracker(): { onEvent(ev: CommandEvent, now: number): CommandRun[]; close(now: number, interrupted: boolean): CommandRun[] } {
  const open = new Map<string, Open>(), background = new Map<string, Open>(), taskOf = new Map<string, string>();
  const run = (id: string, o: Open, exit: CommandExit, ms: number | null): CommandRun => ({ id, at: new Date(o.startedAt).toISOString(), ms: ms === null ? null : Math.max(0, ms), cls: o.cls, exit, ...(o.bg ? { bg: true as const } : {}) });
  const drain = (now: number, interrupted: boolean): CommandRun[] => {
    const out = [...open].map(([id, o]) => (interrupted ? run(id, o, 'interrupted', now - o.startedAt) : run(id, o, 'unfinished', null)));
    open.clear();
    return out;
  };
  return {
    onEvent(ev, now) {
      if (ev.type === 'tool-use') {
        if (ev.name !== 'Bash' || !ev.toolUseId || typeof ev.input?.command !== 'string') return [];
        open.set(ev.toolUseId, { cls: classifyCommand(ev.input.command), startedAt: now, bg: ev.input.run_in_background === true, ...(ev.batch ? { batch: ev.batch } : {}) });
        while (open.size > CAP) open.delete(open.keys().next().value!);
        return [];
      }
      if (ev.type === 'tool-result') {
        const id = ev.toolUseId ?? '', o = open.get(id);
        if (!o) return [];
        open.delete(id);
        // Commands of one batch run one after the other: the ones asked with this one start now. Two sub-agents' commands really overlap.
        if (o.batch) for (const other of open.values()) if (other.batch === o.batch && !other.bg && other.startedAt >= o.startedAt) other.startedAt = now;
        const text = resultText(ev.content);
        if (ev.isError && STOPPED_RUNNING.test(text)) return [run(id, o, 'interrupted', now - o.startedAt)];
        if (ev.nonExecutionKind && NEVER_RAN.has(ev.nonExecutionKind)) return [];
        if (ev.nonExecutionKind === 'interrupted' || ev.nonExecutionKind === 'cancelled' || (ev.isError && INTERRUPTED.test(text))) return [run(id, o, 'interrupted', now - o.startedAt)];
        if (ev.isError) return [run(id, o, 'failed', now - o.startedAt)];
        if (o.bg || BACKGROUNDED.test(text)) {
          o.bg = true;
          if (o.done) return [run(id, o, o.done, now - o.startedAt)];
          background.set(id, o);
          while (background.size > CAP) background.delete(background.keys().next().value!);
          return [run(id, o, 'background', null)];
        }
        return [run(id, o, 'ok', now - o.startedAt)];
      }
      if (ev.type === 'task') {
        if (ev.taskId && ev.toolUseId) taskOf.set(ev.taskId, ev.toolUseId);
        if (!ev.status || (ev.kind !== 'notification' && ev.kind !== 'updated')) return [];
        const id = ev.toolUseId ?? (ev.taskId ? taskOf.get(ev.taskId) : undefined) ?? '';
        const b = background.get(id);
        if (b) { background.delete(id); return [run(id, b, exitOfTask(ev.status), now - b.startedAt)]; }
        const o = open.get(id);
        if (o) o.done = exitOfTask(ev.status);
        return [];
      }
      // A clean turn end keeps what is open (a background sub-agent's command still runs); a cut turn ends it.
      if (ev.type === 'turn-end' && (ev.isError || ev.stopReason === 'interrupted')) return drain(now, true);
      return [];
    },
    close(now, interrupted) {
      const out = drain(now, interrupted);
      background.clear(); taskOf.clear(); // their launch record already says « not measured »
      return out;
    },
  };
}

export const commandsFile = (home: string, run: string): string => path.join(path.dirname(stateFile(home, run)), 'commands.jsonl');

/** The line of one record: the named fields only, so nothing else a caller holds can reach the disk. */
export function commandLine(r: CommandRecord): string {
  return `${JSON.stringify({ ticket: r.ticket, role: r.role, ws: r.ws, id: r.id, at: r.at, ms: r.ms, cls: r.cls, exit: r.exit, ...(r.bg ? { bg: true } : {}) })}\n`;
}

/** `ws`'s place in the run: the implementer or the recorded reviewer of a ticket of state.json; null = neither (the plan agent, a stranger). */
export function memberOf(state: unknown, ws: string): { ticket: string; role: MemberRole } | null {
  const tickets = (state as { tickets?: Record<string, { implementer?: unknown; review?: { reviewer?: { id?: unknown } | null } | null }> } | null)?.tickets ?? {};
  for (const [ticket, t] of Object.entries(tickets)) {
    if (t.implementer === ws) return { ticket, role: 'implementer' };
    if (t.review?.reviewer?.id === ws) return { ticket, role: 'reviewer' };
  }
  return null;
}

/** Read the records back, one per command (a later line of the same command replaces the earlier). null = the run has no file: it was not recorded. */
export function readCommands(file: string): CommandRecord[] | null {
  let raw: string;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
  const byId = new Map<string, CommandRecord>();
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let r: CommandRecord;
    try { r = JSON.parse(line) as CommandRecord; } catch { continue; } // a torn last line after a kill
    if (!r || typeof r.ticket !== 'string' || typeof r.id !== 'string' || !Number.isFinite(Date.parse(r.at)) || !COMMAND_CLASSES.includes(r.cls) || (r.ms !== null && !Number.isFinite(r.ms))) continue;
    byId.set(`${r.ws} ${r.id}`, r);
  }
  return [...byId.values()];
}
