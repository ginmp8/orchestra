// #904 open point 4 (raised by #902) — WHO WINS when a `<noun> <verb>` is claimed by both the registry (#904: `/call`, journaled, host-resolved target)
// and an old-verb alias (#902: argv rewrite onto the legacy switch). ONE pure function decides, the CLI's `main` runs it first.
//   1. A `<noun> <verb>` that is a CLI_REGISTRY entry ALWAYS runs through `/call` — an alias never shadows it.
//   2. Else an alias row for that `<noun> <verb>` rewrites to the legacy verb (`workspace spawn …` → `spawn …`).
//   3. Else, when the noun is also a top-level legacy command (`run`, `fanout`, `browser`…), the legacy switch gets argv unchanged.
//   4. Else the verb is unknown: the refusal lists the registry verbs AND the alias verbs of the noun.
// An alias runs legacy code and covers NO host method: every host member needs its registry entry (cli-registry-check.ts, no pending list).
import { NOUN_HELP, type CliRegistryEntry } from './cli-registry.ts';
import { renderNounHelp } from './cli-grammar.ts';

export interface LegacyAlias {
  noun: string;
  /** The new verb; `'*'` = the old verb's first argument IS the new verb (`linear add` → `ticket add`). */
  verb: string;
  /** The old verb takes the SAME args as the registry entry of that `<noun> <verb>`: when the registry has it, the old name runs through `/call` (hint + count kept). Default false. */
  sameArgs?: boolean;
  /** #902: the old verb keeps ITS OWN code on purpose although the registry serves the new spelling (different authority/semantics: `rename` carries `from`, the registry rename is the human's). Not a collision; the old name stays legacy. */
  keepsLegacy?: boolean;
}

export interface DispatchTables {
  registry: readonly CliRegistryEntry[];
  /** Old verb name → its place in the grammar (#902's `CLI_ALIASES`). */
  aliases: Readonly<Record<string, LegacyAlias>>;
  /** First words the legacy switch owns whatever the verb (`run`, `fanout`…): a verb the registry and the aliases do not claim falls through to it. */
  legacyCommands?: ReadonlySet<string>;
}

export type Route =
  | { route: 'none' }
  /** `argv` = what the verb switch runs; `oldName` set when the caller typed an OLD name (hint + count). */
  | { route: 'legacy'; argv: string[]; oldName?: string }
  /** `orchestra <noun> <verb> …` served by the registry: `rest` = argv after the noun (verb first), `oldName` when an old name was routed here. */
  | { route: 'registry'; noun: string; rest: string[]; oldName?: string }
  | { route: 'noun-help'; noun: string }
  | { route: 'unknown'; noun: string; verb: string; error: string };

const isHelp = (a: string | undefined): boolean => a === '--help' || a === '-h' || a === 'help';
const hasEntry = (r: readonly CliRegistryEntry[], noun: string, verb: string): boolean => r.some((x) => x.noun === noun && x.verb === verb);
const isRegistryVerb = (r: readonly CliRegistryEntry[], noun: string, verb: string): boolean => hasEntry(r, noun, verb) || (noun === 'log' && verb === 'calls');

export const registryNounSet = (registry: readonly CliRegistryEntry[]): Set<string> => new Set([...registry.map((x) => x.noun), 'log']);
export const aliasNounSet = (aliases: Readonly<Record<string, LegacyAlias>>): Set<string> => new Set(Object.values(aliases).map((a) => a.noun));

/** The verbs a noun answers to, registry first: what `<noun> --help` and the unknown-verb refusal list. */
export function verbsOfNoun(noun: string, t: DispatchTables): { verb: string; legacy: boolean }[] {
  const out: { verb: string; legacy: boolean }[] = t.registry.filter((x) => x.noun === noun).map((x) => ({ verb: x.verb, legacy: false }));
  if (noun === 'log') out.push({ verb: 'calls', legacy: false });
  for (const a of Object.values(t.aliases)) {
    if (a.noun === noun && a.verb !== '*' && !out.some((o) => o.verb === a.verb)) out.push({ verb: a.verb, legacy: true });
  }
  return out;
}

/** The alias row an `<noun> <verb>` argv reaches: exact verb first, then the noun's `*` row. */
function aliasFor(noun: string, verb: string | undefined, aliases: Readonly<Record<string, LegacyAlias>>): { old: string; star: boolean } | undefined {
  for (const [old, a] of Object.entries(aliases)) if (a.noun === noun && a.verb !== '*' && a.verb === verb) return { old, star: false };
  for (const [old, a] of Object.entries(aliases)) if (a.noun === noun && a.verb === '*') return { old, star: true };
  return undefined;
}

export function routeInvocation(argv: readonly string[], t: DispatchTables): Route {
  const [first, second, ...rest] = argv;
  if (first === undefined) return { route: 'none' };
  const nouns = registryNounSet(t.registry);
  const oldAlias = Object.prototype.hasOwnProperty.call(t.aliases, first) ? t.aliases[first] : undefined;

  // An OLD name typed as such: it runs its legacy code — unless the registry serves its new spelling with the SAME args.
  if (oldAlias && !nouns.has(first)) {
    if (oldAlias.sameArgs && oldAlias.verb !== '*' && hasEntry(t.registry, oldAlias.noun, oldAlias.verb)) {
      return { route: 'registry', noun: oldAlias.noun, rest: [oldAlias.verb, ...argv.slice(1)], oldName: first };
    }
    return { route: 'legacy', argv: [...argv], oldName: first };
  }

  const isNoun = nouns.has(first) || aliasNounSet(t.aliases).has(first);
  if (!isNoun) return { route: 'legacy', argv: [...argv] };

  if (second === undefined || isHelp(second)) return { route: 'noun-help', noun: first };
  if (isRegistryVerb(t.registry, first, second)) return { route: 'registry', noun: first, rest: [second, ...rest] };
  const a = aliasFor(first, second, t.aliases);
  if (a) return { route: 'legacy', argv: a.star ? [a.old, second, ...rest] : [a.old, ...rest] };
  if (t.legacyCommands?.has(first)) return { route: 'legacy', argv: [...argv] };
  const verbs = verbsOfNoun(first, t).map((v) => v.verb);
  return { route: 'unknown', noun: first, verb: second, error: `orchestra ${first}: unknown verb "${second}" — verbs: ${verbs.join(', ')} (orchestra ${first} --help)` };
}

/** The alias table must not contradict the registry. Pure; cli-dispatch.test.ts runs it over the real lists (and #902's `CLI_ALIASES` once it lands). */
export function aliasProblems(t: Pick<DispatchTables, 'registry' | 'aliases'>): string[] {
  const out: string[] = [];
  const nouns = registryNounSet(t.registry);
  for (const [old, a] of Object.entries(t.aliases)) {
    if (nouns.has(old)) out.push(`old verb name "${old}" is also a grammar noun — \`orchestra ${old}\` would be ambiguous`);
    if (!NOUN_HELP[a.noun]) out.push(`alias ${old} → noun "${a.noun}" has no NOUN_HELP line (\`orchestra --help\` could not list it)`);
    if (a.verb !== '*' && hasEntry(t.registry, a.noun, a.verb) && !a.sameArgs && !a.keepsLegacy) {
      out.push(`alias ${old} → \`${a.noun} ${a.verb}\` collides with a CLI_REGISTRY entry (the registry wins; the old name's args differ): give the old verb another new spelling, or mark it sameArgs so it runs through /call`);
    }
  }
  return out;
}

/** `orchestra <noun> --help` when the registry owns the noun: the generated page, then the verbs that still run the legacy way. Undefined = no registry verb (the alias-only noun page is the CLI's own). */
export function renderDispatchNounHelp(noun: string, t: DispatchTables): string | undefined {
  if (!registryNounSet(t.registry).has(noun)) return undefined;
  const legacy = verbsOfNoun(noun, t).filter((v) => v.legacy).map((v) => v.verb);
  const page = renderNounHelp(noun, t.registry);
  return legacy.length ? `${page}\nAlso (run the older way, same names): ${legacy.join(', ')}\n` : page;
}
