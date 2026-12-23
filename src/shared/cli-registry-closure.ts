// #903 (CLI 9/10, spec #890) — the last host members no other ticket claimed: with these, every HOST_API_METHODS / HOST_PUSH_SUBSCRIPTIONS member has an entry and the PENDING list is gone.
// One entry per host method (cli-registry.ts spreads this list). `workspace` / `agent` entries act on a session: args[0] is the target the /call route resolves.
import type { CliArg, CliRegistryEntry } from './cli-registry.ts';

const pos = (name: string, type: CliArg['type'] = 'string', required = true): CliArg => ({ name, type, required, positional: true });
const TARGET: CliArg = { name: 'target', type: 'workspace', required: true, positional: true };
const e = (noun: string, verb: string, method: string, help: string, o: { writes: boolean; target?: boolean; args?: CliArg[] }): CliRegistryEntry => ({
  noun, verb, method, args: [...(o.target ? [TARGET] : []), ...(o.args ?? [])], writes: o.writes, secret: false, targetRequired: o.target === true, help,
});

export const CLOSURE_REGISTRY_ENTRIES: readonly CliRegistryEntry[] = [
  e('workspace', 'create', 'createWorkspace', 'Create a workspace from a CreateWorkspaceInput JSON ({repoPath, baseBranch?, task?, model?, …}) — the New Workspace dialog', { writes: true, args: [pos('input', 'json')] }),
  e('workspace', 'delete', 'deleteWorkspace', 'Delete a workspace: stops its session, closes its browser panel, removes the worktree', { writes: true, target: true }),
  e('workspace', 'delete-many', 'deleteWorkspaces', 'Delete several workspaces (the multi-select Delete), progress pushed as on the window', { writes: true, args: [pos('workspaces', 'workspace[]')] }),
  e('workspace', 'output', 'noAgentPane', "A no-agent workspace's output: log tail + its fan-out run's ticket board", { writes: false, target: true }),
  e('workspace', 'set-active', 'setActiveWorkspace', 'Tell the host which workspace the window has open (what « seen » reads)', { writes: true, target: true }),
  e('agent', 'restart', 'restartAgent', 'Restart the agent session keeping its conversation (the toolbar Restart)', { writes: true, target: true }),
  e('agent', 'skills', 'agentSkills', 'The skills the session can invoke', { writes: false, target: true }),
  e('agent', 'models', 'agentModels', 'The models the session can switch to', { writes: false, target: true }),
  e('run', 'vague-marks', 'vagueMarks', 'The runs asleep right now (the Vague endormie marks the sidebar draws)', { writes: false }),
  e('run', 'vague-relance', 'relanceVague', 'Relance a run asleep: nudge its coordinator again (the sidebar mark\'s Relancer)', { writes: true, args: [pos('runId')] }),
  e('slack', 'ecoutes', 'slackEcoutes', 'Every open Slack écoute: who is awaited, where, since when, and whether Slack hears anything', { writes: false }),
  e('slack', 'ecoute-stop', 'stopSlackEcoute', "Close one écoute by its id (the app's Stop button)", { writes: true, args: [pos('id')] }),
  e('log', 'write', 'log', 'Append a line to the host log (level: error | warn | info | debug | trace); a diagnostic, not a state change', { writes: false, args: [pos('level'), pos('message'), { name: 'meta', type: 'json', required: false, positional: false }] }),
];
