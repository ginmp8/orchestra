// `orchestra workspace spawn --profile` (#401, #1160, ADR 0019): the PURE answer to it. Every new workspace carries the
// profil principal, so naming it is already done and any other profile cannot be carried. The flag writes nothing on the
// new record.
import { mainProfile } from './browser-profile.ts';
import type { BrowserProfile } from './types.ts';

export type SpawnProfileDecision =
  | { kind: 'none' } // no `--profile`: nothing to say
  | { kind: 'honoured'; message: string }
  | { kind: 'refused'; message: string };

/** `requested` = the raw `--profile` value (a profile id or its name); undefined = the flag was not given. A refusal
 *  never looks up any profile but the principal, so it reveals nothing about the others. */
export function decideSpawnProfile(input: { requested: string | undefined; profiles: readonly BrowserProfile[] }): SpawnProfileDecision {
  if (input.requested === undefined) return { kind: 'none' };
  const requested = input.requested.trim();
  const main = mainProfile(input.profiles);
  if (main && (requested === main.id || requested.toLowerCase() === main.name.toLowerCase())) {
    return { kind: 'honoured', message: `Profile “${main.name}”: every workspace carries it, so the worker's browser panel opens signed in with it.` };
  }
  return {
    kind: 'refused',
    message: `--profile not applied: only the profil principal can be carried, not ${JSON.stringify(requested.slice(0, 40))}. The worker starts on the profil principal.`,
  };
}
