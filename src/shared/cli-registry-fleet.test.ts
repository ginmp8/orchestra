import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLI_REGISTRY, PENDING_METHODS } from './cli-registry.ts';
import { FLEET_REGISTRY_ENTRIES } from './cli-registry-fleet.ts';
import { HOST_API_METHODS } from './host-api-split.ts';

// #901 — the fleet / system nouns. Expectations are literals: the methods the ticket names, and which of them write.
const CLAIMED = [
  'pausePause', 'pauseResume', 'pauseRelease', 'pauseOverview',
  'busHumanGates', 'resolveHumanGate',
  'busSnapshot', 'busListRuns', 'busSwitches', 'setBusSwitches', 'busCapSummary', 'getBusDivergence',
  'sampleResources', 'memoryBanner', 'watchersStatus',
  'listSelfTuneRuns', 'startSelfTune', 'getSelfTuneOutput', 'listSelfTuneReports', 'readSelfTuneLessons',
  'importToSandbox', 'ejectFromSandbox', 'backupSandbox', 'sandboxControlState', 'takeSandboxControl',
  'appUpdateState', 'relaunchInstalled', 'claudeCodeUpdateState', 'runClaudeCodeUpdate', 'ackClaudeCodeUpdate', 'getEnvStatus', 'getUsage',
  'logPath', 'logLevel',
];
const WRITES = [
  'pausePause', 'pauseResume', 'pauseRelease', 'resolveHumanGate', 'setBusSwitches', 'startSelfTune',
  'importToSandbox', 'ejectFromSandbox', 'backupSandbox', 'takeSandboxControl',
  'relaunchInstalled', 'runClaudeCodeUpdate', 'ackClaudeCodeUpdate',
];

test('criterion 1: every claimed method is a registry entry and none is left in PENDING_METHODS', () => {
  const methods = FLEET_REGISTRY_ENTRIES.map((e) => e.method);
  assert.deepEqual([...methods].sort(), [...CLAIMED].sort(), 'the entries cover exactly the ticket\'s methods');
  const registered = new Set(CLI_REGISTRY.map((e) => e.method));
  for (const m of CLAIMED) {
    assert.ok(HOST_API_METHODS.includes(m), `${m} is a host method`);
    assert.ok(registered.has(m), `${m} is in CLI_REGISTRY`);
    assert.ok(!PENDING_METHODS.includes(m), `${m} left PENDING_METHODS`);
  }
  const noun = new Set(FLEET_REGISTRY_ENTRIES.map((e) => e.noun));
  assert.deepEqual([...noun].sort(), ['app', 'bus', 'gate', 'insights', 'log', 'resources', 'run', 'sandbox']);
  const keys = FLEET_REGISTRY_ENTRIES.map((e) => `${e.noun} ${e.verb}`);
  assert.equal(new Set(keys).size, keys.length, 'no noun/verb twice');
});

test('criterion 4: writes are flagged (so the /call route journals them), reads are not, and no entry shadows --json', () => {
  for (const e of FLEET_REGISTRY_ENTRIES) {
    assert.equal(e.writes, WRITES.includes(e.method), `${e.noun} ${e.verb}: writes flag`);
    assert.ok(!e.args.some((a) => a.name === 'json'), `${e.noun} ${e.verb} must not declare its own --json`);
    assert.ok(e.help.length > 0);
  }
});
