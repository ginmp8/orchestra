// #904 (CLI 1/10) owns this file. THIS COPY is #900's build-against stand-in for the frozen v1 names — `CliRegistryEntry`, `CLI_REGISTRY`, `PENDING_METHODS`;
// the CONNECT merge of #904 replaces it (take #904's file, keep the three lines marked `#900`, delete the repo/review/ticket names from its PENDING list).
import { HOST_API_METHODS, HOST_PUSH_SUBSCRIPTIONS } from './host-api-split.ts';
import { TOOLS_REGISTRY_ENTRIES } from './cli-registry-tools.ts'; // #900

export type CliArgType = 'string' | 'number' | 'boolean' | 'string[]' | 'json';

export interface CliArg {
  name: string;
  type: CliArgType;
  required: boolean;
  /** true = `orchestra <noun> <verb> <value>`; false = `--name value`. */
  positional: boolean;
}

export interface CliRegistryEntry {
  noun: string;
  verb: string;
  /** A `HOST_API_METHODS` member, or an `on*` member of `HOST_PUSH_SUBSCRIPTIONS`. */
  method: string;
  /** In handler-parameter order, WITHOUT the workspace id of a `targetRequired` method (the host resolves the target and passes it first). */
  args: readonly CliArg[];
  /** A write call: one journal line through `appendCallJournal`. */
  writes: boolean;
  secret: boolean;
  /** A session-acting command: refused without a target (workspace id, branch or handle). */
  targetRequired: boolean;
  help: string;
}

export const CLI_REGISTRY: readonly CliRegistryEntry[] = [...TOOLS_REGISTRY_ENTRIES]; // #900

const REGISTERED_BY_900 = new Set(TOOLS_REGISTRY_ENTRIES.map((e) => e.method));
/** Host methods / subscriptions neither registered nor yet claimed. #900 took its repo / review / ticket methods out. */
export const PENDING_METHODS: readonly string[] = [...HOST_API_METHODS, ...HOST_PUSH_SUBSCRIPTIONS].filter((m) => !REGISTERED_BY_900.has(m)); // #900
