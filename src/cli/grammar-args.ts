// #902: tests of a verb's BEHAVIOUR call it by its grammar spelling — an old name prints the stderr hint and announces itself to the host (src/cli/cli-aliases.test.ts owns that).
import { CLI_ALIASES } from '../shared/cli-aliases.ts';

/** `['spawn', …]` → `['workspace', 'spawn', …]`; a `*` verb (`linear`) → `['ticket', …]`; anything else unchanged. */
export function grammarArgs(args: string[]): string[] {
  // a spelling #904's registry serves (`workspace rename`) is another code path: the old name is the one that keeps the legacy behaviour under test
  if (args[0] !== undefined && CLI_ALIASES[args[0]]?.keepsLegacy) return args;
  const a = args[0] !== undefined && Object.prototype.hasOwnProperty.call(CLI_ALIASES, args[0]) ? CLI_ALIASES[args[0]] : undefined;
  if (!a) return args;
  return a.verb === '*' ? [a.noun, ...args.slice(1)] : [a.noun, a.verb, ...args.slice(1)];
}
