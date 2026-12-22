// #1050 — every Compte's transcripts, read once. Synchronous and streamed: the folders weigh gigabytes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { expandConfigDir } from '../shared/accounts.ts';
import { pastRunsOfLine, type PastRun } from '../shared/feature-import.ts';
import { appStoreFile } from './store-file.ts';

/** The config dirs of the default login and of every Compte in the app's store (`[]` accounts when the store cannot be read). */
export function transcriptConfigDirs(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string[] {
  let accounts: { configDir?: unknown }[] = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(appStoreFile(env, home), 'utf8')) as { accounts?: unknown };
    if (Array.isArray(parsed.accounts)) accounts = parsed.accounts as { configDir?: unknown }[];
  } catch { /* no store = no Compte beyond the default login */ }
  const dirs = [
    path.join(home, '.claude'),
    env.CLAUDE_CONFIG_DIR ?? '',
    ...accounts.map((a) => expandConfigDir(typeof a?.configDir === 'string' ? a.configDir : '', home, env)),
  ];
  return [...new Set(dirs.filter(Boolean))];
}

export interface TranscriptScan {
  /** Every run of every readable transcript, one per tool call (`key`). */
  runs: PastRun[];
  files: number;
  /** Torn or unreadable transcripts (and unreadable folders): nothing of them is imported. */
  skipped: number;
}

function* linesOf(file: string): Generator<string> {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1 << 20);
    const decoder = new StringDecoder('utf8');
    let rest = '';
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      const parts = (rest + decoder.write(buf.subarray(0, n))).split('\n');
      rest = parts.pop() as string;
      yield* parts;
    }
    rest += decoder.end();
    if (rest) yield rest;
  } finally {
    fs.closeSync(fd);
  }
}

/** Reads `<configDir>/projects/**\/*.jsonl`; a folder or file reached twice (a shared or linked `projects`) is read once. */
export function scanTranscripts(configDirs: readonly string[]): TranscriptScan {
  const runs = new Map<string, PastRun>();
  const visited = new Set<string>();
  let files = 0;
  let skipped = 0;
  const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT';

  const walk = (p: string): void => {
    let real: string;
    let stat: fs.Stats;
    try {
      real = fs.realpathSync(p);
      stat = fs.statSync(real);
    } catch (e) {
      if (!missing(e)) skipped++;
      return;
    }
    if (visited.has(real)) return;
    visited.add(real);
    try {
      if (stat.isDirectory()) {
        for (const name of fs.readdirSync(real).sort()) walk(path.join(real, name));
        return;
      }
      if (!stat.isFile() || !p.endsWith('.jsonl')) return;
      const found: PastRun[] = [];
      for (const line of linesOf(real)) if (line.trim()) found.push(...pastRunsOfLine(line)); // throws on a torn line
      for (const r of found) if (!runs.has(r.key)) runs.set(r.key, r);
      files++;
    } catch {
      skipped++;
    }
  };

  for (const dir of configDirs) walk(path.join(dir, 'projects'));
  return { runs: [...runs.values()], files, skipped };
}
