// Écoute Slack catch-up (#1077) — the PURE half: how Slack timestamps order, where a re-read starts, and what of it is still owed.

/** One message as the Slack process reads it from a listened place's history. */
export interface SlackHistoryMessage {
  ts: string;
  /** The author: a user id, or the bot id of a message that carries no user. */
  user: string;
  /** The thread root when the message is a reply (absent for a top-level message, the thread parent included). */
  threadTs?: string;
  text: string;
}

/** Slack ts = `<seconds>.<micro>`: compared as two integers — a float drops the last microsecond digits. */
export function compareSlackTs(a: string, b: string): number {
  const [as = '0', au = ''] = a.split('.');
  const [bs = '0', bu = ''] = b.split('.');
  return Number(as) - Number(bs) || Number(au.padEnd(9, '0')) - Number(bu.padEnd(9, '0'));
}

/** Where a re-read of a listened place starts: the last delivered message, else the moment the écoute opened. */
export function catchupOldest(e: { lastDeliveredTs?: string; openedAt: number }): string {
  return e.lastDeliveredTs ?? (e.openedAt / 1000).toFixed(6);
}

/** What is still owed: strictly after `after`, one per ts, oldest first. */
export function pendingSlackMessages<M extends { ts: string }>(messages: Iterable<M>, after: string): M[] {
  const byTs = new Map<string, M>();
  for (const m of messages) if (compareSlackTs(m.ts, after) > 0) byTs.set(m.ts, m);
  return [...byTs.values()].sort((a, b) => compareSlackTs(a.ts, b.ts));
}
