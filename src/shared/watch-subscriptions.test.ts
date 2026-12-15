// #898 — every host push subscription is a `watch` entry, and the table matches the preload's real channels.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST_PUSH_SUBSCRIPTIONS } from './host-api-split.ts';
import { WATCH_SUBSCRIPTIONS, resolveSubscriptions, pushMatchesWs } from './watch-subscriptions.ts';
import { CLI_REGISTRY, PENDING_METHODS } from './cli-registry.ts';
import { WAIT_TIMEOUT_EXIT_CODE } from './cli-exit-codes.ts';
import { parseDuration } from './agent-wait.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

test('every HOST_PUSH_SUBSCRIPTIONS member has a watch entry and a CLI_REGISTRY entry (none left PENDING) — and no entry names a subscription the host lacks', () => {
  assert.deepEqual(PENDING_METHODS.filter((m) => HOST_PUSH_SUBSCRIPTIONS.includes(m)), []);
  const host = [...HOST_PUSH_SUBSCRIPTIONS].sort();
  assert.deepEqual(WATCH_SUBSCRIPTIONS.map((s) => s.subscription).sort(), host);
  assert.deepEqual(CLI_REGISTRY.filter((e) => e.noun === 'watch').map((e) => e.method).sort(), host);
  assert.equal(new Set(WATCH_SUBSCRIPTIONS.map((s) => s.name)).size, host.length, 'CLI words are unique');
});

test('each entry’s channel is the one the preload really subscribes the same `on*` to', () => {
  const preload = fs.readFileSync(path.join(here, '..', 'preload', 'index.ts'), 'utf8');
  for (const s of WATCH_SUBSCRIPTIONS) {
    const m = new RegExp(`${s.subscription}: \\([^)]*\\) => \\{[\\s\\S]*?ipcRenderer\\.on\\('([^']+)'`).exec(preload);
    assert.equal(m?.[1], s.channel, s.subscription);
  }
});

test('words resolve (CLI word, host name, all); an unknown one is refused naming the known ones; --ws never matches a fleet-wide push', () => {
  const r = resolveSubscriptions(['agent-event', 'onAgentNeedsInput']);
  assert.ok(r.ok && r.subs.length === 2);
  const all = resolveSubscriptions(['all']);
  assert.ok(all.ok && all.subs.length === HOST_PUSH_SUBSCRIPTIONS.length);
  const bad = resolveSubscriptions(['nope']);
  assert.ok(!bad.ok && /agent-event/.test(bad.error));
  assert.ok(!resolveSubscriptions([]).ok);
  const usage = WATCH_SUBSCRIPTIONS.find((s) => s.name === 'usage-update')!;
  assert.equal(pushMatchesWs(usage, [{}], 'B'), false);
  assert.equal(pushMatchesWs(usage, [{}], null), true);
  const upd = WATCH_SUBSCRIPTIONS.find((s) => s.name === 'workspace-update')!;
  assert.equal(pushMatchesWs(upd, [{ id: 'B' }], 'B'), true);
  assert.equal(pushMatchesWs(upd, [{ id: 'C' }], 'B'), false);
});

test('durations and the timeout code', () => {
  assert.deepEqual(['500ms', '30s', '5m', '1h', '2'].map(parseDuration), [500, 30_000, 300_000, 3_600_000, 2000]);
  assert.deepEqual(['0', 'abc', '-3s', ''].map(parseDuration), [null, null, null, null]);
  assert.ok(WAIT_TIMEOUT_EXIT_CODE !== 0 && WAIT_TIMEOUT_EXIT_CODE !== 1 && WAIT_TIMEOUT_EXIT_CODE !== 2);
});

test('`orchestra agent --help` lists wait beside the grammar verbs, and `agent wait --help` prints its usage (grammar help, not a run)', async () => {
  const { renderNounHelp, renderVerbHelp } = await import('./cli-grammar.ts');
  assert.match(renderNounHelp('agent'), /wait <ws> --for <string>/);
  assert.match(renderVerbHelp('agent', 'wait') ?? '', /block until the workspace is idle \| needs-input \| turn-end/);
});
