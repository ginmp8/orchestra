// #904 — the completeness rule of the CLI registry, as a pure function (cli-registry.test.ts runs it over the real lists; the test also feeds it a drifted copy and expects it red).
import type { CliRegistryEntry } from './cli-registry.ts';

export interface RegistryCheckInput {
  hostMethods: readonly string[];
  pushSubscriptions: readonly string[];
  /** The window's own actions (`FRONTEND_ONLY_COMMANDS`): an entry may name one; the split test checks which must (#1187). */
  windowMethods?: readonly string[];
  registry: readonly CliRegistryEntry[];
}

export function registryProblems(i: RegistryCheckInput): string[] {
  const out: string[] = [];
  const host = new Set([...i.hostMethods, ...i.pushSubscriptions]);
  const registered = new Map<string, number>();
  for (const e of i.registry) registered.set(e.method, (registered.get(e.method) ?? 0) + 1);
  for (const m of host) {
    if (!registered.has(m)) out.push(`host member ${m} has no CLI_REGISTRY entry (a new UI capability must ship with its CLI command; there is no pending list, #903)`);
  }
  const window = new Set(i.windowMethods ?? []);
  for (const e of i.registry) if (!host.has(e.method) && !window.has(e.method)) out.push(`registry entry ${e.noun} ${e.verb} names ${e.method}, which is no host method, push subscription nor window action`);
  for (const [m, n] of registered) if (n > 1) out.push(`${m} has ${n} registry entries (one entry per host method)`);
  const seen = new Set<string>();
  for (const e of i.registry) {
    const k = `${e.noun} ${e.verb}`;
    if (seen.has(k)) out.push(`${k} is registered twice`);
    seen.add(k);
    if (e.targetRequired !== (e.args[0]?.name === 'target' && e.args[0]?.type === 'workspace' && e.args[0]?.positional)) out.push(`${k}: targetRequired must match a positional workspace \`target\` as first arg`);
  }
  return out;
}
