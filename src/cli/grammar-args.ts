// #902: tests of a verb's BEHAVIOUR call it by its grammar spelling — an old name prints the stderr hint and announces itself to the host (src/cli/cli-aliases.test.ts owns that).
import { CLI_ALIASES } from '../shared/cli-aliases.ts';

/** `['spawn', …]` → `['workspace', 'spawn', …]`; a `*` verb (`linear`) → `['ticket', …]`; `rename` stays as is (#904 owns `workspace rename`); anything else unchanged. */
export function grammarArgs(args: string[]): string[] {
  const a = args[0] !== undefined && args[0] !== 'rename' && Object.prototype.hasOwnProperty.call(CLI_ALIASES, args[0]) ? CLI_ALIASES[args[0]] : undefined;
  if (!a) return args;
  return a.verb === '*' ? [a.noun, ...args.slice(1)] : [a.noun, a.verb, ...args.slice(1)];
}
