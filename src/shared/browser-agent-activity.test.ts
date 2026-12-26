import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_BROWSING_COMMAND_MAX_MS, AGENT_BROWSING_LINGER_MS, AgentBrowsingBook } from './browser-agent-activity.ts';

test('a sign marks the workspace until the linger has passed since the LAST one', () => {
  const b = new AgentBrowsingBook();
  b.sign('ws-a', 1000);
  b.sign('ws-a', 5000);
  assert.deepEqual(b.marked(5000 + AGENT_BROWSING_LINGER_MS - 1), [{ wsId: 'ws-a' }]);
  assert.equal(b.nextExpiryAt(), 5000 + AGENT_BROWSING_LINGER_MS);
  assert.deepEqual(b.marked(5000 + AGENT_BROWSING_LINGER_MS), []);
  assert.equal(b.nextExpiryAt(), null);
});

test('a running command keeps the mark past the linger; its end starts the linger; a hung one stops counting at the cap', () => {
  const b = new AgentBrowsingBook();
  const end = b.start('ws-a', 't2', 0);
  assert.deepEqual(b.marked(AGENT_BROWSING_LINGER_MS + 10_000), [{ wsId: 'ws-a', tabId: 't2' }]);
  end(50_000);
  assert.equal(b.nextExpiryAt(), 50_000 + AGENT_BROWSING_LINGER_MS);
  b.start('ws-b', 't1', 0);
  assert.deepEqual(b.marked(AGENT_BROWSING_COMMAND_MAX_MS).map((m) => m.wsId), []);
});

test('the tab is the latest one the agent was on; a call without a tab keeps it', () => {
  const b = new AgentBrowsingBook();
  b.start('ws-a', 't1', 0)(1);
  b.sign('ws-a', 2, 't3');
  b.sign('ws-a', 3);
  assert.deepEqual(b.marked(4), [{ wsId: 'ws-a', tabId: 't3' }]);
});

test('a forgotten workspace stays forgotten when a command of it settles late', () => {
  const b = new AgentBrowsingBook();
  const end = b.start('ws-a', 't1', 0);
  b.forget('ws-a');
  end(10);
  assert.deepEqual(b.marked(10), []);
});
