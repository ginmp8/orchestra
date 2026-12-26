// The background SCRIPTS of a session (Bash `run_in_background`, Monitor): what the strip above the composer and the sidebar count show. Pure: fold helpers + transcript / output parsing.
import type { BackgroundTask } from './types';

const isAgentTask = (t: Pick<BackgroundTask, 'taskType' | 'subagentType'>): boolean =>
  !!t.subagentType || t.taskType === 'subagent' || t.taskType === 'local_agent';

/** Every running command, foreground or background, first-seen order. */
export function runningShells(tasks: Record<string, BackgroundTask> | undefined): BackgroundTask[] {
  return tasks ? Object.values(tasks).filter((t) => t.status === 'running' && !isAgentTask(t)) : [];
}

/** The running scripts, first-seen order. A subagent has its own surfaces; a foreground Bash is the turn's own tool call. */
export function runningScripts(tasks: Record<string, BackgroundTask> | undefined): BackgroundTask[] {
  return runningShells(tasks).filter((t) => !t.foreground);
}

/** A foreground command younger than this stays out of the strip: every short Bash would make the composer jump. */
export const FOREGROUND_STRIP_MS = 10_000;

/** What the strip above the composer lists: the background scripts plus the command that has been holding the turn for a while. */
export function stripScripts(tasks: Record<string, BackgroundTask> | undefined, now: number): BackgroundTask[] {
  return runningShells(tasks).filter((t) => !t.foreground || now - t.startedAt >= FOREGROUND_STRIP_MS);
}

/** Longer than this, a `description` is no name: the CLI puts the whole command there when the agent described nothing. */
const NAME_MAX = 120;
const SHORT_COMMAND_MAX = 60;
const oneLine = (s: string | undefined): string => (s ?? '').trim().replace(/\s+/g, ' ');

/** What a human reads for a script: the agent's description, else a short command as it is, else a plain sentence plus the command on one line (without its leading `cd`). */
export function scriptLabel(t: Pick<BackgroundTask, 'description' | 'command' | 'foreground'>): { title: string; command?: string } {
  const name = oneLine(t.description);
  const command = oneLine(t.command);
  if (name && name !== command && name.length <= NAME_MAX && !t.description.trim().includes('\n')) return { title: name };
  const short = (command || name).replace(/^cd [^\s;&]+ ?(?:;|&&) ?/, '');
  if (short && short.length <= SHORT_COMMAND_MAX) return { title: short };
  return { title: t.foreground ? 'L’agent attend la fin d’une commande' : 'Script sans nom', ...(short ? { command: short } : {}) };
}

export const scriptTitle = (t: Parameters<typeof scriptLabel>[0]): string => scriptLabel(t).title;

/** The last non-blank line of an output tail. */
export function lastOutputLine(tail: string | undefined): string {
  return tail?.trimEnd().split('\n').pop()?.trim() ?? '';
}

/** Raw bytes read off an output file → what a human reads: no ANSI colour, a `\r` progress line reduced to its last state, at most `max` lines. */
export function cleanOutputTail(raw: string, max = 40): string {
  // eslint-disable-next-line no-control-regex
  const lines = raw.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r\n/g, '\n').split('\n').map((l) => l.replace(/\r+$/, '').split('\r').pop() ?? '');
  return lines.join('\n').trimEnd().split('\n').slice(-max).join('\n');
}

/** « 45 s », « 52 min », « 2 h 05 ». */
export function shortDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
}

export interface ScriptLaunch { description?: string; command?: string; startedAt?: number; outputPath?: string }

/** Find how task `id` was launched in a session transcript: a keeper reattach gives the live ids, never the command nor the real start. null = not in this text. */
export function parseScriptLaunch(transcript: string, id: string): ScriptLaunch | null {
  const lineAt = (i: number): string => {
    const end = transcript.indexOf('\n', i);
    return transcript.slice(transcript.lastIndexOf('\n', i) + 1, end < 0 ? undefined : end);
  };
  const json = (line: string): any => { try { return JSON.parse(line); } catch { return null; } }; // eslint-disable-line @typescript-eslint/no-explicit-any
  for (const key of ['backgroundTaskId', 'taskId']) {
    const needle = `"${key}":${JSON.stringify(id)}`;
    for (let i = transcript.indexOf(needle); i >= 0; i = transcript.indexOf(needle, i + 1)) {
      const rec = json(lineAt(i));
      if (rec?.type !== 'user' || rec.toolUseResult?.[key] !== id || !Array.isArray(rec.message?.content)) continue;
      const toolId = rec.message.content.find((b: { type?: string }) => b.type === 'tool_result')?.tool_use_id;
      const at = Date.parse(rec.timestamp);
      const out: ScriptLaunch = { ...(Number.isFinite(at) ? { startedAt: at } : {}), ...(typeof rec.toolUseResult.backgroundOutputPath === 'string' ? { outputPath: rec.toolUseResult.backgroundOutputPath } : {}) };
      const useNeedle = `"id":${JSON.stringify(toolId ?? '')}`;
      for (let j = transcript.lastIndexOf(useNeedle, i); toolId && j >= 0; j = j > 0 ? transcript.lastIndexOf(useNeedle, j - 1) : -1) {
        const content = json(lineAt(j))?.message?.content;
        const use = Array.isArray(content) ? content.find((b: { type?: string; id?: string }) => b.type === 'tool_use' && b.id === toolId) : undefined;
        if (!use) continue;
        if (typeof use.input?.command === 'string') out.command = use.input.command;
        if (typeof use.input?.description === 'string') out.description = use.input.description;
        break;
      }
      return out;
    }
  }
  return null;
}

const same = (a: BackgroundTask, b: BackgroundTask): boolean =>
  a.status === b.status && a.description === b.description && a.command === b.command && a.startedAt === b.startedAt && a.outputTail === b.outputTail && a.lastOutputAt === b.lastOutputAt && a.foreground === b.foreground;

/** Bring the window's folded tasks in line with the host's list (read at `askedAt`). The window loses tasks on every reload, the host on none of its own reads:
 *  a host task is added or completed; a task still `running` here that the host no longer knows (its session ended or restarted) is REMOVED — not `stopped`, so a later reattach can show it again.
 *  A finished card here is never touched. Same reference when nothing changed. */
export function reconcileTasks(mine: Record<string, BackgroundTask>, host: readonly BackgroundTask[], askedAt: number): Record<string, BackgroundTask> {
  const byId = new Map(host.map((t) => [t.id, t]));
  const out: Record<string, BackgroundTask> = {};
  let changed = false;
  for (const [id, t] of Object.entries(mine)) {
    const h = byId.get(id);
    byId.delete(id);
    if (t.status !== 'running') { out[id] = t; continue; }
    if (!h) {
      if (t.startedAt < askedAt) changed = true; // else: born after the question
      else out[id] = t;
      continue;
    }
    const merged: BackgroundTask = { ...t, ...h, description: h.description || t.description, startedAt: Math.min(h.startedAt, t.startedAt) };
    if (same(t, merged)) out[id] = t;
    else { out[id] = merged; changed = true; }
  }
  for (const h of byId.values()) if (h.status === 'running') { out[h.id] = h; changed = true; }
  return changed ? out : mine;
}
