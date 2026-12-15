// #902: the argv an `orchestra <noun> <verb>` / old-verb spelling reaches the verb switch with — #904's `routeInvocation` decides (the registry wins).
// Kept out of cli-aliases.ts so the grep gate (which imports that file alone) needs no registry module.
import { CLI_ALIASES } from './cli-aliases.ts';
import { CLI_REGISTRY } from './cli-registry.ts';
import { routeInvocation } from './cli-dispatch.ts';

export interface GrammarRewrite {
  /** The argv the verb switch runs (the OLD verb first, whichever spelling was typed). */
  argv: string[];
  /** Set when the caller typed an OLD name: the host counts it and the hint prints. */
  oldName?: string;
}

/** Both spellings reach the same code: `workspace spawn …` → `spawn …` (no hint, no count); `spawn …` → unchanged + `oldName`. #904's `routeInvocation` decides (the registry wins). */
export function rewriteGrammar(argv: readonly string[]): GrammarRewrite {
  const r = routeInvocation(argv, { registry: CLI_REGISTRY, aliases: CLI_ALIASES });
  if (r.route === 'legacy') return { argv: r.argv, ...(r.oldName ? { oldName: r.oldName } : {}) };
  return { argv: [...argv], ...(r.route === 'registry' && r.oldName ? { oldName: r.oldName } : {}) };
}

