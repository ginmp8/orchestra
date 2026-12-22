// STAND-IN for #1045's module (interface v1): one JSON line per record. Replaced by #1045's SQLite store at CONNECT.
import fs from 'node:fs';
import path from 'node:path';

export interface EmploiInput {
  feature: string;
  part: string;
  source: 'human' | 'agent' | 'host';
  outcome?: 'ok' | 'refused' | 'failed';
  durationMs?: number;
  at?: number;
  rebuilt?: boolean;
}

const file = (home: string): string => path.join(home, 'feature-stand-in.jsonl');

function append(home: string, row: object): void {
  try {
    fs.mkdirSync(home, { recursive: true });
    fs.appendFileSync(file(home), JSON.stringify(row) + '\n');
  } catch {
    /* never throws */
  }
}

export function recordEmploi(home: string, x: EmploiInput): void {
  append(home, { kind: 'emploi', ...x });
}

export function recordAbandon(home: string, x: { feature: string; part: string; source: 'human' | 'agent' | 'host'; at?: number }): void {
  append(home, { kind: 'abandon', ...x });
}

export function openFeatureStore(home: string): { rows(): Record<string, unknown>[] } {
  return {
    rows: () => (fs.existsSync(file(home)) ? fs.readFileSync(file(home), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : []),
  };
}
