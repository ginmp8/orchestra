// #904 — the completeness rule of the CLI registry, as a pure function (cli-registry.test.ts runs it over the real lists; the test also feeds it a drifted copy and expects it red).
import type { CliRegistryEntry } from './cli-registry.ts';

export interface RegistryCheckInput {
  hostMethods: readonly string[];
  pushSubscriptions: readonly string[];
  registry: readonly CliRegistryEntry[];
  pending: readonly string[];
}

export function registryProblems(i: RegistryCheckInput): string[] {
  const out: string[] = [];
  const host = new Set([...i.hostMethods, ...i.pushSubscriptions]);
  const registered = new Map<string, number>();
  for (const e of i.registry) registered.set(e.method, (registered.get(e.method) ?? 0) + 1);
  const pending = new Set(i.pending);
  for (const m of host) {
    const reg = registered.has(m);
    if (!reg && !pending.has(m)) out.push(`host member ${m} is neither a CLI_REGISTRY entry nor in PENDING_METHODS (a new UI capability must ship with its CLI command)`);
    if (reg && pending.has(m)) out.push(`${m} is registered AND still in PENDING_METHODS — remove it from PENDING_METHODS`);
  }
  for (const e of i.registry) if (!host.has(e.method)) out.push(`registry entry ${e.noun} ${e.verb} names ${e.method}, which is no host method nor push subscription`);
  for (const [m, n] of registered) if (n > 1) out.push(`${m} has ${n} registry entries (one entry per host method)`);
  for (const m of pending) if (!host.has(m)) out.push(`PENDING_METHODS lists ${m}, which is no host method nor push subscription`);
  const seen = new Set<string>();
  for (const e of i.registry) {
    const k = `${e.noun} ${e.verb}`;
    if (seen.has(k)) out.push(`${k} is registered twice`);
    seen.add(k);
    if (e.targetRequired !== (e.args[0]?.name === 'target' && e.args[0]?.type === 'workspace' && e.args[0]?.positional)) out.push(`${k}: targetRequired must match a positional workspace \`target\` as first arg`);
  }
  return out;
}
