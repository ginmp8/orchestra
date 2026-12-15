// #902 (spec #890, ADR 0016): every old CLI verb name is a deprecated alias of `orchestra <noun> <verb>`. ONE table feeds the argv rewrite
// (both spellings run the same code), the stderr hint, `orchestra --help` (new names only), the host's per-old-name counter and the grep gate.

export interface CliAlias {
  noun: string;
  /** The new verb; `'*'` = the old verb's first argument IS the new verb (`linear add` → `ticket add`). */
  verb: string;
}

/** Old verb name → its place in the grammar. Removal of a name is a later ticket, gated on the host counter reading zero for 14 days. */
export const CLI_ALIASES: Readonly<Record<string, CliAlias>> = {
  spawn: { noun: 'workspace', verb: 'spawn' },
  peers: { noun: 'workspace', verb: 'peers' },
  whoami: { noun: 'workspace', verb: 'whoami' },
  status: { noun: 'workspace', verb: 'status' },
  rename: { noun: 'workspace', verb: 'rename' },
  'set-base': { noun: 'workspace', verb: 'set-base' },
  'set-repo': { noun: 'workspace', verb: 'set-repo' },
  'adopt-repo': { noun: 'workspace', verb: 'adopt-repo' },
  attach: { noun: 'workspace', verb: 'attach' },
  detach: { noun: 'workspace', verb: 'detach' },
  delete: { noun: 'workspace', verb: 'delete' },
  'verify-landed': { noun: 'workspace', verb: 'verify-landed' },
  'reload-skills': { noun: 'workspace', verb: 'reload-skills' },
  restart: { noun: 'agent', verb: 'restart' },
  handoff: { noun: 'agent', verb: 'handoff' },
  send: { noun: 'bus', verb: 'send' },
  check: { noun: 'bus', verb: 'check' },
  ack: { noun: 'bus', verb: 'ack' },
  ask: { noun: 'bus', verb: 'ask' },
  token: { noun: 'bus', verb: 'token' },
  message: { noun: 'bus', verb: 'message' },
  'bus-status': { noun: 'bus', verb: 'status' },
  linear: { noun: 'ticket', verb: '*' },
  accounts: { noun: 'account', verb: '*' },
  repos: { noun: 'repo', verb: '*' },
  'add-repo': { noun: 'repo', verb: 'add' },
  'migrate-account': { noun: 'account', verb: 'migrate' },
};

export const isOldVerb = (name: string): boolean => Object.prototype.hasOwnProperty.call(CLI_ALIASES, name);

/** The nouns the aliases introduced (the ones `orchestra <noun> --help` lists). */
export const ALIAS_NOUNS: readonly string[] = [...new Set(Object.values(CLI_ALIASES).map((a) => a.noun))];

/** `orchestra <noun> <verb>` for an old verb; a `*` verb takes the call's first argument when it is a word. */
export function newFormOf(old: string, args: readonly string[] = []): string | undefined {
  const a = CLI_ALIASES[old];
  if (!a || !isOldVerb(old)) return undefined;
  if (a.verb !== '*') return `orchestra ${a.noun} ${a.verb}`;
  const sub = args[0];
  return `orchestra ${a.noun} ${sub && /^[a-z][a-z-]*$/.test(sub) ? sub : '<verb>'}`;
}

/** The stderr line an old name prints before it runs unchanged. */
export function aliasHint(old: string, args: readonly string[] = []): string {
  return `renamed: use ${newFormOf(old, args) ?? 'orchestra <noun> <verb>'}`;
}

export interface GrammarRewrite {
  /** The argv the verb switch runs (the OLD verb first, whichever spelling was typed). */
  argv: string[];
  /** Set when the caller typed an OLD name: the host counts it and the hint prints. */
  oldName?: string;
}

/** Both spellings reach the same code: `workspace spawn …` → `spawn …` (no hint, no count); `spawn …` → unchanged + `oldName`. */
export function rewriteGrammar(argv: readonly string[], registered: (noun: string, verb: string) => boolean = () => false): GrammarRewrite {
  const [first, second, ...rest] = argv;
  if (first === undefined) return { argv: [...argv] };
  if (isOldVerb(first)) return { argv: [...argv], oldName: first };
  if (!ALIAS_NOUNS.includes(first)) return { argv: [...argv] };
  // a `<noun> <verb>` #904's registry owns (`workspace rename`) stays on the generated route; only its OLD spelling is the alias.
  if (second !== undefined && registered(first, second)) return { argv: [...argv] };
  // exact `<noun> <verb>` first (`repo add` → add-repo), then the `*` verb of the noun (`repo list` → repos list).
  for (const [old, a] of Object.entries(CLI_ALIASES)) {
    if (a.noun === first && a.verb !== '*' && a.verb === second) return { argv: [old, ...rest] };
  }
  for (const [old, a] of Object.entries(CLI_ALIASES)) {
    if (a.noun === first && a.verb === '*') return { argv: [old, ...(second === undefined ? [] : [second]), ...rest] };
  }
  return { argv: [...argv] };
}

/** The old verbs and their new `<noun> <verb>` spelling, for a noun's help page. */
export function nounVerbs(noun: string): string[] {
  return Object.values(CLI_ALIASES)
    .filter((a) => a.noun === noun)
    .map((a) => a.verb)
    .filter((v, i, all) => all.indexOf(v) === i);
}

/** The line every session's startup notice carries (ADR 0016) — the one place its wording lives. */
export const GRAMMAR_NOTICE =
  '[orchestra] The whole app is driven by `orchestra <noun> <verb>` — see `orchestra --help`.';

// ── the host's per-old-name counter, as `orchestra bus-status` prints it ─────────────────────────────────────────────────────────
export interface AliasCallView {
  name: string;
  count: number;
  /** ms epoch of the last call. */
  lastAt: number;
}

/** `old names: spawn ×3 (last 2026-12-14), send ×1 (last …)` — or `none called`. Pure; the host's counter is the only input. */
export function formatAliasLine(calls: readonly AliasCallView[]): string {
  const live = calls.filter((c) => c.count > 0).sort((a, b) => a.name.localeCompare(b.name));
  if (live.length === 0) return 'old verb names: none called — removable once this reads zero for 14 days';
  return `old verb names: ${live.map((c) => `${c.name} ×${c.count} (last ${new Date(c.lastAt).toISOString().slice(0, 10)})`).join(', ')} — removable once zero for 14 days`;
}
