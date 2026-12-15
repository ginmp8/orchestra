// #904 — the call journal's line format, filters and `--since` parsing. Pure: the host appends (main/call-journal.ts), `orchestra log calls` reads (cli/log-calls.ts).
// One line per WRITE call through `/call`; never the arguments (a secret can ride them), never a read.

export const CALL_JOURNAL_FILE = 'call-journal.jsonl';

export interface CallJournalLine {
  /** Epoch ms. */
  at: number;
  /** The calling workspace id, resolved by the HOST from {id, key} (ADR 0008); null = no workspace (a human's shell) or a caller the host could not vouch for. */
  caller: string | null;
  method: string;
  /** The resolved target workspace id (the raw ref when it did not resolve); null = the method has no target. */
  target: string | null;
  outcome: 'ok' | 'refused';
  reason?: string;
}

export function serializeJournalLine(l: CallJournalLine): string {
  const clean = (s: string | null | undefined) => (s == null ? null : String(s).replace(/[\r\n]+/g, ' ').slice(0, 300));
  return JSON.stringify({
    at: l.at,
    caller: clean(l.caller),
    method: l.method,
    target: clean(l.target),
    outcome: l.outcome,
    ...(l.reason ? { reason: clean(l.reason) } : {}),
  });
}

export function parseJournal(text: string): CallJournalLine[] {
  const out: CallJournalLine[] = [];
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    try {
      const o = JSON.parse(raw) as Partial<CallJournalLine>;
      if (typeof o.at === 'number' && typeof o.method === 'string' && (o.outcome === 'ok' || o.outcome === 'refused')) {
        out.push({ at: o.at, caller: o.caller ?? null, method: o.method, target: o.target ?? null, outcome: o.outcome, ...(o.reason ? { reason: o.reason } : {}) });
      }
    } catch {
      /* a torn line is skipped, never fatal */
    }
  }
  return out;
}

export interface JournalFilter {
  /** Lines whose caller OR target is this workspace (full id or an id prefix of ≥ 4 chars). */
  ws?: string;
  /** Epoch ms: only lines at or after. */
  since?: number;
}

const idMatches = (id: string | null, ws: string): boolean => !!id && (id === ws || (ws.length >= 4 && id.startsWith(ws)));

export function filterJournal(lines: readonly CallJournalLine[], f: JournalFilter): CallJournalLine[] {
  return lines.filter((l) => (f.since === undefined || l.at >= f.since) && (!f.ws || idMatches(l.caller, f.ws) || idMatches(l.target, f.ws)));
}

/** `--since`: a duration (`90s`, `30m`, `2h`, `7d`) back from `now`, an ISO date/time, or epoch ms. */
export function parseSince(raw: string, now: number): { ok: true; at: number } | { ok: false; error: string } {
  const v = raw.trim();
  const dur = /^(\d+)\s*(s|m|h|d)$/.exec(v);
  if (dur) return { ok: true, at: now - Number(dur[1]) * { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[dur[2] as 's' | 'm' | 'h' | 'd'] };
  if (/^\d{13,}$/.test(v)) return { ok: true, at: Number(v) }; // epoch ms
  if (/^\d{10}$/.test(v)) return { ok: true, at: Number(v) * 1000 }; // epoch seconds
  if (/^\d+$/.test(v)) return { ok: false, error: `--since: "${raw}" is not a duration (30m, 2h, 7d), an ISO date or an epoch` };
  const t = Date.parse(v);
  if (Number.isFinite(t)) return { ok: true, at: t };
  return { ok: false, error: `--since: "${raw}" is not a duration (30m, 2h, 7d), an ISO date or an epoch in ms` };
}

export function formatJournalLine(l: CallJournalLine): string {
  const when = new Date(l.at).toISOString();
  return `${when}  ${(l.caller ?? '(human)').slice(0, 8).padEnd(8)}  ${l.method}  ${l.target ? l.target.slice(0, 8) : '-'}  ${l.outcome}${l.reason ? `: ${l.reason}` : ''}`;
}
