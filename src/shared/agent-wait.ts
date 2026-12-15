// `orchestra agent wait <ws> --for idle|needs-input|turn-end [--timeout D]` (#898): a predicate over the `/watch` stream of the target workspace.
import type { WatchLine, WatchReadyLine } from './watch-subscriptions.ts';

export const WAIT_STATES = ['idle', 'needs-input', 'turn-end'] as const;
export type WaitState = (typeof WAIT_STATES)[number];

/** The subscriptions the predicate reads (the CLI opens `/watch` on these, scoped to the target). */
export const WAIT_SUBSCRIPTIONS = ['onAgentEvent', 'onAgentFinished', 'onAgentNeedsInput', 'onWorkspaceUpdate', 'onWorkspaceRemoved', 'onWorkspacesRemoved'] as const;

const ANSWERABLE = new Set(['permission-request', 'user-dialog-request', 'elicitation-request']);

export function isWaitState(s: string): s is WaitState {
  return (WAIT_STATES as readonly string[]).includes(s);
}

/** The target was deleted / archived while waiting: it can never reach the state. */
export function lineRemoved(line: WatchLine): boolean {
  return line.channel === 'workspace:removed' || line.channel === 'workspaces:removed';
}

/** `500ms` | `30s` | `5m` | `1h` | bare seconds → ms; null when not a positive duration. */
export function parseDuration(raw: string): number | null {
  const m = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(raw.trim());
  if (!m) return null;
  const n = Number(m[1]) * ({ ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[m[2] ?? 's'] as number);
  return n > 0 && n <= MAX_TIMER_MS ? n : null;
}

/** `setTimeout` overflows past 2^31-1 ms (~24.8 days) and fires at once: a longer duration is refused, never a false timeout. */
const MAX_TIMER_MS = 2_147_483_647;

/** The state already true when the stream arms — idle: the workspace is idle now; needs-input: it already waits. turn-end is never « already »: it is the NEXT turn's end. */
export function alreadyReached(want: WaitState, ready: WatchReadyLine): boolean {
  if (want === 'idle') return ready.status === 'idle';
  if (want === 'needs-input') return ready.status === 'waiting';
  return false;
}

/** Whether one stream line reaches `want` (the line is already scoped to the target by the host). */
export function lineReaches(want: WaitState, line: WatchLine): boolean {
  const ev = line.channel === 'agent:event' ? (line.args[1] as { type?: string } | undefined) : undefined;
  switch (want) {
    case 'turn-end':
      return ev?.type === 'turn-end' || line.channel === 'agent:finished';
    case 'idle':
      return ev?.type === 'turn-end' || line.channel === 'agent:finished' || (line.channel === 'workspace:update' && (line.args[0] as { status?: string } | undefined)?.status === 'idle');
    case 'needs-input':
      return line.channel === 'agent:needs-input' || (ev?.type !== undefined && ANSWERABLE.has(ev.type)) || (line.channel === 'workspace:update' && (line.args[0] as { status?: string } | undefined)?.status === 'waiting');
  }
}
