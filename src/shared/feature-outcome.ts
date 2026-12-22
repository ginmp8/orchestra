// #1047: what a phone / Slack operation's answer counts as. `{ok:false}` is a refusal unless the site marked it `asFailed` (the act ran and broke).
const failed = new WeakSet<object>();

export function asFailed<T extends object>(result: T): T {
  failed.add(result);
  return result;
}

export function outcomeOf(result: unknown): 'ok' | 'refused' | 'failed' {
  if (!result || typeof result !== 'object' || (result as { ok?: unknown }).ok !== false) return 'ok';
  return failed.has(result) ? 'failed' : 'refused';
}
