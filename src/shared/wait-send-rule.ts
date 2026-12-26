// #1139 — WHEN a wait is sent to the owner in Slack (spec #1134): ONE rule for every kind of wait and every agent.
// Not while the workspace is seen; a delay (0 by default) counted from the opening or from leaving it; never in quiet hours.
// Pure: the clock is an argument, quiet hours are read in the computer's local time.

export interface WaitSendSettings {
  waitDelayMin: number;
  /** « HH:MM » local; quietStart === quietEnd = no quiet hours. */
  quietStart: string;
  quietEnd: string;
}

export const DEFAULT_WAIT_SEND: WaitSendSettings = { waitDelayMin: 0, quietStart: '22:00', quietEnd: '08:00' };
export const WAIT_DELAY_MAX_MIN = 1440;
/** A workspace left this short a while ago is still in front of the human: a focus flicker or an app re-attach sends nothing. */
export const WAIT_LEAVE_SETTLE_MS = 2000;

/** « HH:MM » → minutes of the day, null when it is not one. */
export function parseClock(value: unknown): number | null {
  const m = typeof value === 'string' ? /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim()) : null;
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function formatClock(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Is `now` inside the quiet hours? Start included, end excluded; a range that crosses midnight wraps. */
export function inQuietHours(now: number, s: Pick<WaitSendSettings, 'quietStart' | 'quietEnd'>): boolean {
  const start = parseClock(s.quietStart);
  const end = parseClock(s.quietEnd);
  if (start === null || end === null || start === end) return false;
  const d = new Date(now);
  const at = d.getHours() * 60 + d.getMinutes();
  return start < end ? at >= start && at < end : at >= start || at < end;
}

/** The next local « quietEnd » strictly after `now`. */
export function nextQuietEnd(now: number, quietEnd: string): number {
  const end = parseClock(quietEnd) ?? 0;
  const d = new Date(now);
  d.setHours(Math.floor(end / 60), end % 60, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

export type WaitSendDecision = { send: true } | { send: false; why: 'seen' | 'delay' | 'quiet'; notBefore?: number };

export function decideWaitSend(i: {
  now: number;
  openedAt: number;
  /** When the human last left the workspace with this wait open (undefined: he never had it in front of him). */
  leftAt?: number;
  /** The human has the workspace in front of him now. */
  seen: boolean;
  settings: WaitSendSettings;
}): WaitSendDecision {
  if (i.seen) return { send: false, why: 'seen' };
  const delay = i.settings.waitDelayMin * 60_000;
  const due = Math.max(i.openedAt + delay, i.leftAt === undefined ? 0 : i.leftAt + Math.max(delay, WAIT_LEAVE_SETTLE_MS));
  if (i.now < due) return { send: false, why: 'delay', notBefore: due };
  if (inQuietHours(i.now, i.settings)) return { send: false, why: 'quiet', notBefore: nextQuietEnd(i.now, i.settings.quietEnd) };
  return { send: true };
}
