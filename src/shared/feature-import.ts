// #1050 — what one transcript line says an agent did with `orchestra`. Pure (no fs): src/cli/feature-import.ts walks the files.
import { isRenamedVerb, newFormOf } from './cli-verb-routes.ts';
import { dayOf } from './feature-report.ts';
import { invocationsOf } from './shell-commands.ts';

/** One `orchestra` run found in a transcript. `key` is the same in every transcript that holds the same tool call (fork, account migration). */
export interface PastRun {
  key: string;
  at: number;
  /** What followed `orchestra`, in today's `<noun> <verb>` spelling. */
  argv: string[];
}

/** The tools whose `input.command` is a shell command. */
const SHELL_TOOLS = new Set(['Bash', 'Monitor']);
const WORD = /^[a-z][a-z0-9-]*$/;

/** An old top-level name (`check`, `spawn`…) rewritten to today's `<noun> <verb>`; anything else is already today's. */
export function todaysArgv(args: readonly string[]): string[] {
  const [first, ...rest] = args;
  if (first === undefined || !isRenamedVerb(first)) return [...args];
  // `accounts add` → `account add`; `accounts`, `repos` or `linear` alone listed.
  const sub = rest[0] !== undefined && WORD.test(rest[0]) ? rest : ['list', ...rest];
  const form = newFormOf(first, sub)!.split(' ').slice(1);
  const named = newFormOf(first) !== newFormOf(first, sub); // the old verb's first argument WAS the grammar verb
  return [...form, ...(named ? sub.slice(1) : rest)];
}

/** The `orchestra` runs of one transcript line. THROWS on a line that is not JSON (a torn transcript). */
export function pastRunsOfLine(line: string): PastRun[] {
  const entry = JSON.parse(line) as { timestamp?: unknown; uuid?: unknown; message?: { content?: unknown } } | null;
  const content = entry?.message?.content;
  if (!Array.isArray(content) || typeof entry?.timestamp !== 'string') return [];
  const at = Date.parse(entry.timestamp);
  if (!Number.isFinite(at)) return [];
  const out: PastRun[] = [];
  content.forEach((block: { type?: unknown; id?: unknown; name?: unknown; input?: { command?: unknown } } | null, b) => {
    if (block?.type !== 'tool_use' || !SHELL_TOOLS.has(String(block.name))) return;
    const command = block.input?.command;
    if (typeof command !== 'string' || !command.includes('orchestra')) return;
    const call = typeof block.id === 'string' ? block.id : `${String(entry.uuid)}/${b}`;
    invocationsOf('orchestra', command).forEach((args, n) => out.push({ key: `${call}#${n}`, at, argv: todaysArgv(args) }));
  });
  return out;
}

/** What the import needs of the catalogue and the store (their owner modules, passed in by the command). */
export interface ImportRules {
  /** The catalogue part a command line is an emploi of; undefined = none (help, a removed verb, a refresh, plumbing). */
  partOfRun: (argv: readonly string[]) => { feature: string; part: string } | undefined;
  /** The ISO day real counting of a feature started. */
  countedSince: (feature: string) => string | undefined;
  /** The first day the store still keeps. */
  keptFrom: string;
}

export interface ImportPlan {
  emplois: { key: string; at: number; feature: string; part: string }[];
  /** On a day real counting already covers. */
  covered: number;
  /** Not an emploi, or older than the store keeps. */
  ignored: number;
}

export function planImport(runs: readonly PastRun[], rules: ImportRules): ImportPlan {
  const plan: ImportPlan = { emplois: [], covered: 0, ignored: 0 };
  for (const run of runs) {
    const found = rules.partOfRun(run.argv);
    const day = dayOf(run.at);
    if (!found || day < rules.keptFrom) { plan.ignored++; continue; }
    const since = rules.countedSince(found.feature);
    if (since !== undefined && day >= since) { plan.covered++; continue; }
    plan.emplois.push({ key: run.key, at: run.at, feature: found.feature, part: found.part });
  }
  return plan;
}
