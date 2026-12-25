// #1137 — the `wait` noun of the CLI registry: « T'attend » (#1134).
import type { CliRegistryEntry } from './cli-registry.ts';

export const WAIT_REGISTRY_ENTRIES: readonly CliRegistryEntry[] = [
  {
    noun: 'wait',
    verb: 'missed',
    method: 'markMissedWait',
    args: [{ name: 'target', type: 'workspace', required: true, positional: true }],
    writes: true,
    secret: false,
    targetRequired: true,
    help: '« Il m\'attendait »: list a workspace the judge missed, and count one miss for its last turn',
  },
];
