// #899 (c-secret-stdin, ADR 0016) — a secret argument never travels in argv: it is refused naming `--stdin`, read from stdin, never echoed nor journaled.
// Pure: the CLI front calls `refuseArgvSecret` BEFORE any host call, so a refused secret is never sent anywhere.
import { SECRET_FLAGS, looksLikeSecret } from './accounts-admin.ts';

/** What the check needs of a registry entry (a `CliRegistryEntry`, or the synthetic one of `settings set <secret-key> <value>`). */
export interface SecretArgEntry {
  secret: boolean;
  args: ReadonlyArray<{ name: string; positional: boolean }>;
  noun?: string;
  verb?: string;
}

/** The secret argument of an entry = its LAST argument (the convention of every secret entry: `<target…> <secret>`). */
export const secretArgOf = (entry: SecretArgEntry): { name: string; positional: boolean } | null =>
  entry.secret && entry.args.length ? entry.args[entry.args.length - 1] : null;

/** Tokens that are not flags — a flag value of a registry entry is never a bare token (secret entries have positional args + `--stdin` / `--json` only). */
const positionalsOf = (argv: readonly string[]): string[] => argv.filter((a) => !a.startsWith('--'));

/** null = argv carries no secret and `--stdin` is present (or the entry is no secret one). Else the refusal text: it names `--stdin` and never echoes an argv token. */
export function refuseArgvSecret(entry: SecretArgEntry, argv: readonly string[]): string | null {
  const secretArg = secretArgOf(entry);
  if (!secretArg) return null;
  const cmd = `orchestra ${entry.noun ?? '<noun>'} ${entry.verb ?? '<verb>'}`;
  const how = `pass it on stdin instead: printf %s "$VALUE" | ${cmd} … --stdin`;
  const bareFlag = (a: string): string => (a.startsWith('--') && a.includes('=') ? a.slice(0, a.indexOf('=')) : a);
  const byName = `--${secretArg.name}`;
  for (const a of argv) {
    const flag = bareFlag(a);
    if (flag === byName || SECRET_FLAGS.includes(flag)) return `${flag} is refused: a secret is never an argument — ${how}`;
    // Only a FLAG value is scanned by shape: a positional beyond the entry's own ones is refused by the count below, and an account id like `sk-work` is legitimate.
    const val = a.startsWith('--') && a.includes('=') ? a.slice(a.indexOf('=') + 1) : '';
    if (val && looksLikeSecret(val)) return `an argument looks like a credential (not echoed): a secret is never an argument — ${how}`;
  }
  const wanted = entry.args.filter((x) => x.positional).length - (secretArg.positional ? 1 : 0);
  if (positionalsOf(argv).length > wanted) return `the ${secretArg.name} is refused as an argument (not echoed): a secret is never an argument — ${how}`;
  if (!argv.includes('--stdin')) return `the ${secretArg.name} is a secret: it is read from stdin only — ${how}`;
  return null;
}

/** The text a refused / failed call may show: the stdin value, wherever it appears, becomes `[redacted]`. */
export const redactSecret = (text: string, secret: string): string => (secret ? text.split(secret).join('[redacted]') : text);

/** Stdin → the secret: ONE trailing newline dropped (`echo`), nothing else touched. Empty → null (a blank would CLEAR the stored value on the host: `clear-*` / `settings clear` do that on purpose). */
export function secretFromStdin(raw: string): string | null {
  const v = raw.replace(/\r?\n$/, '');
  return v.length ? v : null;
}
