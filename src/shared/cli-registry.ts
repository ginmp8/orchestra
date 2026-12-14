// #896 PLACEHOLDER of #904's frozen `cli-registry.ts` (the shape only) so this branch type-checks before #904 merges; CONNECT replaces this file with #904's and keeps the spread.
import { AGENT_REGISTRY_ENTRIES } from './cli-registry-agent.ts';

export type CliArgType = 'string' | 'number' | 'boolean' | 'json';
export interface CliRegistryArg { name: string; type: CliArgType; required: boolean; positional: boolean }
export interface CliRegistryEntry {
  noun: string; verb: string;
  /** A HOST_API_METHODS member (or an `on*` HOST_PUSH_SUBSCRIPTIONS member). */
  method: string;
  /** The handler's arguments AFTER the target workspace id (the host resolves the target and passes it first when `targetRequired`). */
  args: CliRegistryArg[];
  writes: boolean; secret: boolean; targetRequired: boolean; help: string;
}
export const CLI_REGISTRY: readonly CliRegistryEntry[] = [...AGENT_REGISTRY_ENTRIES];
export const PENDING_METHODS: readonly string[] = [];
