// #1156 — the host's side of the command costs: it watches the session events of a Boucle member (the same stream the Agent view renders) and appends one line per finished shell command to the run's commands.jsonl.
// An observer only: it is never between the CLI and its command, the write is asynchronous, and a failure is one log line.
import fs from 'node:fs/promises';
import { commandLine, commandsFile, createCommandTracker, memberOf, type CommandEvent, type CommandRun } from '../shared/fanout-commands.ts';
import { stateFile } from '../shared/fanout-state.ts';
import { isLoopRun } from '../shared/fanout-member.ts';
import { log } from './logger';
import { orchestraHome } from './platform';
import { store } from './store';
import { resolveWaveRunId } from './workspaces';

interface Watched { wsId: string; run: string; tracker: ReturnType<typeof createCommandTracker> }
/** Keyed by the session object: a session that ends never closes the commands of the one that replaced it. */
const watched = new WeakMap<object, Watched>();
let writes: Promise<void> = Promise.resolve();

function persist(w: Watched, runs: CommandRun[]): void {
  if (!runs.length) return;
  writes = writes.then(async () => {
    const home = orchestraHome();
    const me = memberOf(JSON.parse(await fs.readFile(stateFile(home, w.run), 'utf8')), w.wsId);
    if (me) await fs.appendFile(commandsFile(home, w.run), runs.map((r) => commandLine({ ...me, ws: w.wsId, ...r })).join(''), { mode: 0o600 });
  }).catch((e) => log.warn(`member commands: not recorded for ${w.wsId}`, e));
}

/** The batch of the `tool_use` blocks of an assistant message: the sub-agent and the API message id they share. */
export function commandBatchOf(msg: { type?: string; parent_tool_use_id?: string | null; message?: unknown }): string | undefined {
  const id = msg.type === 'assistant' ? (msg.message as { id?: unknown } | null | undefined)?.id : undefined;
  return typeof id === 'string' ? `${msg.parent_tool_use_id ?? ''} ${id}` : undefined;
}

/** One event of `session` (the workspace `wsId`). Only a member of a run the loop leads is watched. Never throws. */
export function noteMemberCommand(session: object, wsId: string, ev: CommandEvent & { at: number }, batch?: string): void {
  try {
    let w = watched.get(session);
    if (!w) {
      if (ev.type !== 'tool-use' || ev.name !== 'Bash') return;
      const ws = store.getWorkspace(wsId);
      const run = ws ? resolveWaveRunId(ws) : null;
      if (!run || !isLoopRun(run, (id) => store.getWorkspace(id))) return;
      watched.set(session, (w = { wsId, run, tracker: createCommandTracker() }));
    }
    persist(w, w.tracker.onEvent(batch ? { ...ev, batch } : ev, ev.at));
  } catch (e) {
    log.warn(`member commands: event dropped for ${wsId}`, e);
  }
}

/** The session is over: what is still open has no end to wait for. */
export function closeMemberCommands(session: object, interrupted: boolean): void {
  const w = watched.get(session);
  if (!w) return;
  watched.delete(session);
  persist(w, w.tracker.close(Date.now(), interrupted));
}

/** Resolves once every record handed over so far is on the disk (or has been logged as lost). */
export const memberCommandsWritten = (): Promise<void> => writes;
