// #1046 — gestures with no counted call, and abandons only the window sees, reported to the app in batches (src/shared/window-usage.ts).
import type { WindowAbandon, WindowGesture, WindowReport } from '../shared/window-usage';

const FLUSH_MS = 2000;
let pending: WindowReport[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

function flush(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const batch = pending;
  pending = [];
  if (batch.length) void window.orchestra.reportUsage?.(batch).catch(() => {});
}

function push(report: WindowReport): void {
  if (typeof window === 'undefined') return;
  pending.push(report);
  timer ??= setTimeout(flush, FLUSH_MS);
}

export const reportGesture = (name: WindowGesture): void => push({ kind: 'gesture', name, at: Date.now() });
export const reportAbandon = (name: WindowAbandon): void => push({ kind: 'abandon', name, at: Date.now() });

if (typeof window !== 'undefined') window.addEventListener('pagehide', flush); // a quit or a reload inside the batch delay
