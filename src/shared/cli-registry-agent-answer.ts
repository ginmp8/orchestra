// #897 — the `agent permission` / `agent answer` registry entries (frozen v1; spread into CLI_REGISTRY by #904's module).
// The shape is #904's `CliRegistryEntry` {noun, verb, method, args, writes, secret, targetRequired, help}; declared structurally
// here until CONNECT brings src/shared/cli-registry.ts, then this becomes `import type { CliRegistryEntry }`.
export interface AnswerRegistryArg { name: string; type: 'string' | 'string[]'; required: boolean; positional: boolean; choices?: readonly string[] }
export interface AnswerRegistryEntry {
  noun: 'agent'; verb: string; method: string; args: readonly AnswerRegistryArg[];
  writes: boolean; secret: boolean; targetRequired: boolean; help: string;
}

export const AGENT_ANSWER_ENTRIES: readonly AnswerRegistryEntry[] = [
  {
    noun: 'agent', verb: 'permission', method: 'agentSdkPermissionReply', writes: true, secret: false, targetRequired: true,
    args: [
      { name: 'ws', type: 'string', required: true, positional: true },
      { name: 'request', type: 'string', required: true, positional: true },
      { name: 'decision', type: 'string', required: true, positional: true, choices: ['allow', 'deny'] },
    ],
    help: "Allow or deny another agent's pending permission request, as the window's dialog does (never your own session).",
  },
  {
    noun: 'agent', verb: 'answer', method: 'agentSdkAnswerableReply', writes: true, secret: false, targetRequired: true,
    args: [
      { name: 'ws', type: 'string', required: true, positional: true },
      { name: 'request', type: 'string', required: true, positional: true },
      { name: 'answers', type: 'string[]', required: true, positional: true },
    ],
    help: "Answer another agent's pending AskUserQuestion: `<label>` for the next open question or `<Question>=<label>` (never your own session).",
  },
];
