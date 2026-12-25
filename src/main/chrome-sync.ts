// PLACEHOLDER of #1161's interface v1, so #1162 builds before it lands. At CONNECT take #1161's file, and make its
// pass obey `createChromeSyncSettingsStore(...).read()`: nothing when off, no cookie of an excluded site.
export async function runChromeSyncPass(): Promise<void> {}

export function chromeSyncStatus(): { lastSuccessAt: number | null; lastFailure: string | null } {
  return { lastSuccessAt: null, lastFailure: null };
}
