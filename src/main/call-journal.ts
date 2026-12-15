// #904 (c-journal) — the host's call journal: ONE line per write call through `/call` (call-route-host.ts), none for a read. Format + file: shared/call-journal-*.ts.
import { orchestraHome } from './platform/index.ts';
import { appendJournalLine, readJournal } from '../shared/call-journal-file.ts';
import type { CallJournalLine, JournalFilter } from '../shared/call-journal-format.ts';

export type { CallJournalLine };

export function appendCallJournal(line: { at: number; caller: string | null; method: string; target: string | null; outcome: 'ok' | 'refused'; reason?: string }): void {
  appendJournalLine(orchestraHome(), line);
}

export function readCallJournal(f: JournalFilter = {}): CallJournalLine[] {
  return readJournal(orchestraHome(), f);
}
