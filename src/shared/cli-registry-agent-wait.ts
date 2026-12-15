// The observation entries of the CLI registry (#898, spec #890): one `watch <word>` entry per host push subscription (HOST_PUSH_SUBSCRIPTIONS, `method` = the `on*` name) spread into
// CLI_REGISTRY, and `agent wait` — a STREAM verb over the same `POST /watch` (no host method behind it), listed in the `agent` help by cli-grammar.ts.
// Both are RUN by src/cli/watch-cmd.ts (a streaming connection), never through the `/call` route.
import { WAIT_STATES } from './agent-wait.ts';
import { WAIT_TIMEOUT_EXIT_CODE } from './cli-exit-codes.ts';
import type { CliArg, CliRegistryEntry } from './cli-registry.ts';
import { WATCH_SUBSCRIPTIONS } from './watch-subscriptions.ts';

/** `orchestra agent wait <ws> --for idle|needs-input|turn-end [--timeout D]` — exit 0 on the state, WAIT_TIMEOUT_EXIT_CODE on timeout. */
export const AGENT_WAIT_ENTRY: { noun: 'agent'; verb: 'wait'; args: readonly CliArg[]; help: string } = {
  noun: 'agent',
  verb: 'wait',
  args: [
    { name: 'ws', type: 'workspace', required: true, positional: true },
    { name: 'for', type: 'string', required: true, positional: false }, // one of WAIT_STATES
    { name: 'timeout', type: 'string', required: false, positional: false }, // a duration: 500ms, 30s, 5m, 1h
  ],
  help: `block until the workspace is ${WAIT_STATES.join(' | ')}; exit 0 on the state, ${WAIT_TIMEOUT_EXIT_CODE} on --timeout`,
};

/** One `watch <word>` entry per host push subscription — a new subscription without its row in WATCH_SUBSCRIPTIONS fails the registry completeness test. */
export const WATCH_REGISTRY_ENTRIES: readonly CliRegistryEntry[] = WATCH_SUBSCRIPTIONS.map((s) => ({
  noun: 'watch',
  verb: s.name,
  method: s.subscription,
  args: [{ name: 'ws', type: 'workspace', required: false, positional: false }],
  writes: false,
  secret: false,
  targetRequired: false,
  help: s.help,
}));
