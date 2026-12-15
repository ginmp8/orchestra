// #897 — the `agent permission` / `agent answer` registry entries (frozen v1). args[0] is the target (`workspace`, filled by the /call route);
// the host runs them through `answerForHuman` (src/main/cli-answer.ts, registered as a /call override), not the plain handler.
import type { CliArg, CliRegistryEntry } from './cli-registry.ts';

const T = (): CliArg => ({ name: 'target', type: 'workspace', required: true, positional: true });
const a = (name: string, type: CliArg['type']): CliArg => ({ name, type, required: true, positional: true });

export const AGENT_ANSWER_ENTRIES: readonly CliRegistryEntry[] = [
  {
    noun: 'agent', verb: 'permission', method: 'agentSdkPermissionReply', writes: true, secret: false, targetRequired: true,
    args: [T(), a('request', 'string'), a('decision', 'string')],
    help: "allow | deny another agent's pending permission request, as the window's dialog does (never your own session — ADR 0016)",
  },
  {
    noun: 'agent', verb: 'answer', method: 'agentSdkAnswerableReply', writes: true, secret: false, targetRequired: true,
    args: [T(), a('request', 'string'), a('answers', 'string[]')],
    help: "answer another agent's pending AskUserQuestion: `<label>` for the next open question or `<Question>=<label>` (never your own session — ADR 0016)",
  },
];
