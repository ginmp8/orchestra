// #896 — the `agent` noun is complete and honest: every entry names a real host method, once; no agentSdk* host method is left out (c-agent-pending); reads are exactly the non-mutating verbs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_ANSWER_ENTRIES } from './cli-registry-agent-answer.ts';
import { AGENT_REGISTRY_ENTRIES } from './cli-registry-agent.ts';
import { HOST_API_METHODS } from './host-api-split.ts';

const READS = ['history', 'rewind-preview', 'queue-list', 'default-model', 'mcp-status', 'tasks-list'];

test('every agent entry names a host method, once, with a unique verb', () => {
  const host = new Set(HOST_API_METHODS);
  for (const e of AGENT_REGISTRY_ENTRIES) assert.ok(host.has(e.method), `${e.verb} → ${e.method} is not a HOST_API_METHODS member`);
  assert.equal(new Set(AGENT_REGISTRY_ENTRIES.map((e) => e.method)).size, AGENT_REGISTRY_ENTRIES.length);
  assert.equal(new Set(AGENT_REGISTRY_ENTRIES.map((e) => e.verb)).size, AGENT_REGISTRY_ENTRIES.length);
});

test('every agentSdk* host method is registered (c-agent-pending), except the answerable/permission pair is registered too', () => {
  const registered = new Set([...AGENT_REGISTRY_ENTRIES, ...AGENT_ANSWER_ENTRIES].map((e) => e.method));
  // agentSdkPermissionReply / agentSdkAnswerableReply are #897's (answerForHuman)
  const missing = HOST_API_METHODS.filter((m) => m.startsWith('agentSdk') && !registered.has(m));
  assert.deepEqual(missing, []);
});

test('writes is false for exactly the read verbs; a session-acting entry requires its target (args[0] = the `workspace` target)', () => {
  for (const e of AGENT_REGISTRY_ENTRIES) {
    assert.equal(e.writes, !READS.includes(e.verb), `${e.verb} writes flag`);
    assert.equal(e.secret, false);
    if (e.targetRequired) assert.deepEqual([e.args[0].type, e.args[0].positional, e.args[0].required], ['workspace', true, true], `${e.verb} args[0]`);
    if (e.verb !== 'tasks-open-transcript') assert.equal(e.targetRequired, true, `${e.verb} must require its target`);
  }
});
