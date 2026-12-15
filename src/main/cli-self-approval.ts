// #897 / ADR 0016 — no self-approval: the one refusal of an answer-for-the-human call. Owner of contract `c-self-approval`.
/** The host methods that answer a request parked by a session (`orchestra agent permission` / `agent answer`). */
export const SELF_APPROVAL_METHODS: readonly string[] = ['agentSdkPermissionReply', 'agentSdkAnswerableReply'];

/** Non-null reason when the host-resolved caller IS the session whose request is answered; null for a human (no caller) or another agent. */
export function refuseSelfApproval(callerWs: string, targetWs: string): string | null {
  if (!callerWs || callerWs !== targetWs) return null;
  return `self-approval refused: workspace ${targetWs} cannot answer a permission request or question of its own session (ADR 0016)`;
}
