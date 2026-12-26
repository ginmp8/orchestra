// #1187 — the app's order to its window: answered, refused, or said unanswered — never a silence.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createWindowCommands, NO_WINDOW_MESSAGE, registerWindowCommands } from './window-commands.ts';

test('ask resolves with the window\'s answer, rejects with its refusal, and says when no window answers', async () => {
  const sent: Array<{ id: number }> = [];
  const w = createWindowCommands({ send: (_c, p) => (sent.push(p as { id: number }), true), timeoutMs: 20 });
  const ok = w.ask({ kind: 'panel-open', wsId: 'a' });
  w.reply(sent[0].id, { ok: true, result: true });
  assert.equal(await ok, true);
  const no = w.ask({ kind: 'prefs-get' });
  w.reply(sent[1].id, { ok: false, error: 'no sound "x"' });
  await assert.rejects(no, /no sound/);
  await assert.rejects(w.ask({ kind: 'prefs-get' }), new RegExp(NO_WINDOW_MESSAGE.slice(0, 30)));
  w.reply(999, { ok: true }); // unknown: ignored
  const none = createWindowCommands({ send: () => false });
  await assert.rejects(none.ask({ kind: 'prefs-get' }), /did not answer/);
});

test('the renderer channels: a preference write that the window refuses comes back as {ok:false, error}', async () => {
  const handlers = new Map<string, (e: unknown, ...a: any[]) => unknown>();
  let w!: ReturnType<typeof createWindowCommands>;
  w = createWindowCommands({ send: (_c, p) => (queueMicrotask(() => w.reply((p as { id: number }).id, { ok: false, error: 'out of range' })), true) });
  registerWindowCommands({ handle: (c, fn) => void handlers.set(c, fn) }, w);
  assert.deepEqual([...handlers.keys()].sort(), ['window:commandReply', 'window:prefs', 'window:setPref']);
  assert.deepEqual(await handlers.get('window:setPref')!(null, 'sidebar.font', 99), { ok: false, error: 'out of range' });
});
