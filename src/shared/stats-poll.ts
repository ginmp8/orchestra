// Which workspaces the 8 s diff-stats poll asks for. Each ask costs the host ~4 `git` spawns (diff, merge state, branch name); asking every
// non-archived workspace every 8 s was ~60 git/s with 128 rows (2026-12-15, daemon at 27 % CPU, 20 points in spawn). An idle worktree holds
// still: it is asked when its status changed since its last ask, and otherwise every `idleEveryMs`. A non-idle one is asked every poll.
export interface StatsPollRow { id: string; status?: string; archived?: boolean }
export interface StatsPollMark { at: number; status?: string }

export const IDLE_STATS_EVERY_MS = 120_000;

export function pickStatsIds(rows: StatsPollRow[], last: ReadonlyMap<string, StatsPollMark>, now: number, idleEveryMs = IDLE_STATS_EVERY_MS): string[] {
  const out: string[] = [];
  for (const w of rows) {
    if (w.archived) continue;
    const m = last.get(w.id);
    if (!m || w.status !== 'idle' || m.status !== w.status || now - m.at >= idleEveryMs) out.push(w.id);
  }
  return out;
}
