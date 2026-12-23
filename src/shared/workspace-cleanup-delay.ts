// #352 — the delay setting's rules. NO imports: the CLI front reads them and must not drag the skill / role modules in.
export const DEFAULT_CLEANUP_DELAY_DAYS = 7;
export const CLEANUP_DELAY_MAX_DAYS = 3650;

/** Why `v` is not a delay, or null. 0 = off. */
export function cleanupDelayError(v: unknown): string | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= CLEANUP_DELAY_MAX_DAYS
    ? null
    : `the delay is a whole number of days, 0 (off) to ${CLEANUP_DELAY_MAX_DAYS}`;
}

/** The stored value, or the default when absent / unreadable. */
export function normalizeCleanupDelayDays(v: unknown): number {
  return cleanupDelayError(v) === null ? (v as number) : DEFAULT_CLEANUP_DELAY_DAYS;
}
