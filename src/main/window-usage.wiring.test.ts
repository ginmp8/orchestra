// #1046 — the app's counter wired as index.ts wires it (real channel table, real catalogue, real store), read back through the real report. The real window: scripts/e2e-window-usage.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installWindowUsage } from './window-usage-host.ts';
import { readFeatureRows } from './feature-store.ts';
import { buildFeatureReport } from '../shared/feature-report.ts';
import { FEATURE_CATALOGUE } from '../shared/feature-catalogue.ts';
import { USAGE_REPORT_CHANNEL } from '../shared/window-usage.ts';

const table = fs.readFileSync(new URL('./api-handlers.ts', import.meta.url), 'utf8').split('export const METHOD_IPC_CHANNELS')[1].split('\n};')[0];
const CHANNELS: Record<string, string> = Object.fromEntries([...table.matchAll(/^\s+(\w+): '([^']+)',/gm)].map((m) => [m[1], m[2]]));

/** A window: invoke by channel, as the preload does. */
function app(results: Record<string, () => unknown> = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-window-usage-'));
  const handlers = new Map<string, (event: unknown, ...args: any[]) => unknown>();
  const ipc = { handle: (c: string, fn: (event: unknown, ...args: any[]) => unknown) => void handlers.set(c, fn) };
  installWindowUsage(ipc, CHANNELS, () => home);
  for (const channel of [...Object.values(CHANNELS), 'voice:start', 'voice:pcm', 'voice:stop']) ipc.handle(channel, () => results[channel]?.());
  const invoke = async (channel: string, ...args: unknown[]) => handlers.get(channel)!(null, ...args);
  const figures = async () => {
    await new Promise((r) => setImmediate(r)); // the store is written after the call answered
    const features = buildFeatureReport(readFeatureRows(home, Date.now()), FEATURE_CATALOGUE, Date.now()).features;
    const total = features.reduce((n, f) => n + f.windows[90].ok + f.windows[90].refused + f.windows[90].failed, 0);
    return { total, of: (id: string) => features.find((f) => f.id === id)!.windows[90] };
  };
  return { invoke, figures };
}

test('C1 one dictation is one emploi, whatever the number of audio chunks', async () => {
  const { invoke, figures } = app({ 'voice:start': () => true });
  await invoke('voice:start', 'w', {});
  for (let i = 0; i < 40; i++) await invoke('voice:pcm', 'w', new ArrayBuffer(3200));
  await invoke('voice:stop', 'w');
  assert.equal((await figures()).total, 1);
  assert.equal((await figures()).of('voice').ok, 1);
});

test('C2 the calls the window makes by itself add no emploi', async () => {
  const { invoke, figures } = app();
  const own = ['getDiffStats', 'findChecks', 'refreshTickets', 'sampleResources', 'runScriptStatus', 'listWorkspaces', 'getUsage', 'getAllAccountUsage', 'noAgentPane', 'setActiveWorkspace', 'markSeen', 'agentSdkStatus', 'agentSdkHistory', 'agentSdkMcpStatus', 'getReviewDiff', 'getStagedDiff', 'nvimStart', 'browserDesignArm', 'browserShow', 'browserSetBounds'];
  for (let i = 0; i < 3; i++) for (const member of own) await invoke(CHANNELS[member]);
  assert.equal((await figures()).total, 0);
});

test('C3 opening the Resources page is one emploi, its refreshes add none', async () => {
  const { invoke, figures } = app();
  await invoke(USAGE_REPORT_CHANNEL, [{ kind: 'gesture', name: 'resources-page', at: Date.now() }]);
  for (let i = 0; i < 30; i++) await invoke(CHANNELS.sampleResources);
  assert.equal((await figures()).total, 1);
  assert.equal((await figures()).of('resources').ok, 1);
});

test('C4 every window gesture that has a part is recorded, once', async () => {
  const { invoke, figures } = app();
  const names = ['resources-page', 'bus-page', 'insights-page', 'diff-open', 'browser-panel', 'file-pane', 'design-mode', 'jump-palette'];
  await invoke(USAGE_REPORT_CHANNEL, names.map((name) => ({ kind: 'gesture', name, at: Date.now() })));
  assert.equal((await figures()).total, names.length);
});

test('C5 a removed queued prompt and an unapplied Rewind are abandons, the applied ones are not', async () => {
  const { invoke, figures } = app({ [CHANNELS.agentSdkQueueRemove]: () => true });
  await invoke(CHANNELS.agentSdkRewindPreview, 'w', 'm');
  await invoke(CHANNELS.agentSdkRewind, 'w', 'm');
  await invoke(CHANNELS.agentSdkSend, 'w', 'queued, will run');
  assert.equal((await figures()).of('rewind').abandoned, 0);
  assert.equal((await figures()).of('prompt-queue').abandoned, 0);
  await invoke(CHANNELS.agentSdkQueueRemove, 'w', 'q1');
  await invoke(USAGE_REPORT_CHANNEL, [{ kind: 'abandon', name: 'rewind', at: Date.now() }]);
  assert.equal((await figures()).of('rewind').abandoned, 1);
  assert.equal((await figures()).of('prompt-queue').abandoned, 1);
});

test('C6 a window call that throws or reports a failure is counted failed or refused', async () => {
  const { invoke, figures } = app({
    [CHANNELS.switchBranch]: () => Promise.reject(new Error('Command failed: git switch no-such-branch')),
    [CHANNELS.flushQueuedPrompts]: () => ({ ok: false, delivered: 0 }),
  });
  await assert.rejects(invoke(CHANNELS.switchBranch, 'w', 'x'));
  await invoke(CHANNELS.flushQueuedPrompts, 'w');
  assert.equal((await figures()).of('switch-branch').failed, 1);
  assert.equal((await figures()).of('switch-branch').ok, 0);
  assert.equal((await figures()).of('prompt-queue').refused, 1);
});

test('C5 queued prompts thrown away by Interrupt are prompt-queue abandons', async () => {
  const { invoke, figures } = app({ [CHANNELS.agentSdkInterrupt]: () => ({ droppedPrompts: 2 }) });
  await invoke(CHANNELS.agentSdkInterrupt, 'w');
  assert.equal((await figures()).of('prompt-queue').abandoned, 2);
});
