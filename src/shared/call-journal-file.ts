// #904 — the call journal on disk: `<ORCHESTRA_HOME>/call-journal.jsonl`, appended by the host, read by the host and by `orchestra log calls` (works with the host down).
// Rotation like the other logs: past ROTATE_BYTES the file becomes `.1` (one generation kept).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CALL_JOURNAL_FILE, filterJournal, parseJournal, serializeJournalLine, type CallJournalLine, type JournalFilter } from './call-journal-format.ts';

export const ROTATE_BYTES = 5 * 1024 * 1024;

export const journalHome = (env: NodeJS.ProcessEnv = process.env): string => env.ORCHESTRA_HOME || path.join(os.homedir(), '.orchestra');

export function appendJournalLine(home: string, line: CallJournalLine): void {
  const file = path.join(home, CALL_JOURNAL_FILE);
  fs.mkdirSync(home, { recursive: true });
  try {
    if (fs.statSync(file).size > ROTATE_BYTES) fs.renameSync(file, `${file}.1`);
  } catch {
    /* no file yet */
  }
  fs.appendFileSync(file, `${serializeJournalLine(line)}\n`, { mode: 0o600 });
}

export function readJournal(home: string, f: JournalFilter = {}): CallJournalLine[] {
  const file = path.join(home, CALL_JOURNAL_FILE);
  const text = [`${file}.1`, file].map((p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } }).join('\n');
  return filterJournal(parseJournal(text), f);
}
