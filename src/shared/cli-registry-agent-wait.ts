// The observation entries of the CLI registry (#898, spec #890): `agent wait` and one `watch` entry per host push subscription (HOST_PUSH_SUBSCRIPTIONS).
// They are STREAM entries — served by `POST /watch`, not by the `{method, args}` call route — so they carry `stream` instead of a host `method`.
import { WAIT_STATES } from './agent-wait.ts';
import { WAIT_TIMEOUT_EXIT_CODE } from './cli-exit-codes.ts';
import { WATCH_SUBSCRIPTIONS } from './watch-subscriptions.ts';

export interface ObservationEntry {
  noun: string;
  verb: string;
  /** Served by the streaming `/watch` route; `subscription` names the HOST_PUSH_SUBSCRIPTIONS member it exposes (absent: a predicate over several). */
  stream: 'watch';
  subscription?: string;
  args: readonly { name: string; type: string; required: boolean; help: string }[];
  writes: false;
  secret: false;
  targetRequired: boolean;
  help: string;
}

/** `orchestra agent wait <ws> --for idle|needs-input|turn-end [--timeout D]` — exit 0 on the state, WAIT_TIMEOUT_EXIT_CODE on timeout. */
export const AGENT_WAIT_ENTRY: ObservationEntry = {
  noun: 'agent',
  verb: 'wait',
  stream: 'watch',
  args: [
    { name: 'ws', type: 'workspace', required: true, help: 'workspace id, branch or handle' },
    { name: '--for', type: WAIT_STATES.join('|'), required: true, help: 'the state to wait for' },
    { name: '--timeout', type: 'duration', required: false, help: `give up after D (500ms, 30s, 5m, 1h); exit ${WAIT_TIMEOUT_EXIT_CODE}` },
  ],
  writes: false,
  secret: false,
  targetRequired: true,
  help: `block until the workspace is idle / needs input / ends its next turn; exit 0 on the state, ${WAIT_TIMEOUT_EXIT_CODE} on --timeout`,
};

/** One `watch <name>` entry per host push subscription — a new subscription without its row here fails host-api-split's completeness test. */
export const WATCH_REGISTRY_ENTRIES: readonly ObservationEntry[] = WATCH_SUBSCRIPTIONS.map((s) => ({
  noun: 'watch',
  verb: s.name,
  stream: 'watch' as const,
  subscription: s.subscription,
  args: [{ name: '--ws', type: 'workspace', required: false, help: 'only the pushes about this workspace' }],
  writes: false as const,
  secret: false as const,
  targetRequired: false,
  help: s.help,
}));

export const AGENT_WAIT_REGISTRY_ENTRIES: readonly ObservationEntry[] = [AGENT_WAIT_ENTRY, ...WATCH_REGISTRY_ENTRIES];
