// #1078 — the hooks-socket route /slackEcouteRules: does this workspace listen? Read by the SessionStart hook that re-injects the écoute rules
// after a compaction. A boolean about the asking workspace, nothing else.

import { listSlackEcoutes } from './slack-ecoute.ts';

export function slackEcouteRulesReply(msg: Record<string, unknown>): { ok: true; listening: boolean } {
  const id = typeof msg.id === 'string' ? msg.id : '';
  return { ok: true, listening: !!id && listSlackEcoutes(id).length > 0 };
}
