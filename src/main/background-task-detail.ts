// Completes the host's background-task list with what only the disk knows: the command, the real start (a keeper reattach stamps its own time) and the output's tail.
import fs from 'node:fs';
import path from 'node:path';
import type { BackgroundTask } from '../shared/types.ts';
import { cleanOutputTail, parseScriptLaunch, runningScripts, type ScriptLaunch } from '../shared/background-scripts.ts';

const TAIL_BYTES = 8 * 1024;
const TRANSCRIPT_MAX_BYTES = 64 * 1024 * 1024;
/** A launch not yet on disk is searched again after this long (the CLI flushes its transcript late). */
export const MISS_RETRY_MS = 15_000;
const CACHE_MAX = 500;
const launches = new Map<string, { launch: ScriptLaunch | null; at: number }>();

async function readTail(file: string, max: number): Promise<{ text: string; mtimeMs: number; size: number } | null> {
  try {
    const st = await fs.promises.stat(file);
    if (!st.isFile()) return null;
    const len = Math.min(st.size, max);
    const fh = await fs.promises.open(file, 'r');
    try {
      const buf = Buffer.alloc(len);
      const { bytesRead } = await fh.read(buf, 0, len, st.size - len);
      const text = buf.toString('utf8', 0, bytesRead);
      return { text: st.size > len ? text.slice(text.indexOf('\n') + 1) : text, mtimeMs: st.mtimeMs, size: st.size };
    } finally {
      await fh.close();
    }
  } catch {
    return null; // gone or unreadable: the task shows without output
  }
}

async function launchOf(transcript: string, id: string, now: number): Promise<ScriptLaunch | null> {
  const key = `${transcript}\0${id}`;
  const hit = launches.get(key);
  if (hit && (hit.launch || now - hit.at < MISS_RETRY_MS)) return hit.launch;
  const read = await readTail(transcript, TRANSCRIPT_MAX_BYTES);
  const launch = read ? parseScriptLaunch(read.text, id) : null;
  if (launches.size >= CACHE_MAX) launches.delete(launches.keys().next().value as string);
  launches.set(key, { launch, at: now });
  return launch;
}

export async function withScriptDetails(tasks: BackgroundTask[], transcript: string | null, now = Date.now()): Promise<BackgroundTask[]> {
  const scripts = new Set(runningScripts(Object.fromEntries(tasks.map((t) => [t.id, t]))).map((t) => t.id));
  if (!transcript || scripts.size === 0) return tasks;
  const out: BackgroundTask[] = [];
  for (const t of tasks) {
    const launch = scripts.has(t.id) ? await launchOf(transcript, t.id, now) : null;
    if (!launch) { out.push(t); continue; }
    // Only the CLI's own `tasks/<id>.output`: the path comes from a file the agent can write.
    const file = launch.outputPath && path.basename(launch.outputPath) === `${t.id}.output` && path.basename(path.dirname(launch.outputPath)) === 'tasks' ? launch.outputPath : null;
    const tail = file ? await readTail(file, TAIL_BYTES) : null;
    out.push({
      ...t,
      description: t.description || launch.description || '',
      startedAt: Math.min(t.startedAt, launch.startedAt ?? t.startedAt),
      ...(launch.command ? { command: launch.command } : {}),
      ...(tail && tail.size > 0 ? { outputTail: cleanOutputTail(tail.text), lastOutputAt: Math.round(tail.mtimeMs) } : {}),
    });
  }
  return out;
}
