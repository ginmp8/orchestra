// #1139 — the sender over a moved clock: once, oldest first, nothing while seen or in quiet hours, sent after a sleep.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWaitSender, type PendingSend } from './wait-send.ts';
import type { WaitSendSettings } from '../shared/wait-send-rule.ts';

const at = (h: number, m = 0, day = 5): number => new Date(2026, 0, day, h, m).getTime();
const min = 60_000;

function world(start: number, over: Partial<WaitSendSettings> = {}, grace = 0) {
  const w = {
    now: start,
    seen: new Set<string>(),
    open: new Map<string, number>(),
    sent: [] as string[],
    failing: false,
    down: false,
    settings: { waitDelayMin: 0, quietStart: '22:00', quietEnd: '08:00', ...over } as WaitSendSettings,
  };
  const sender = createWaitSender({ isSeen: (ws) => w.seen.has(ws), settings: () => w.settings, now: () => w.now, tickMs: 3_600_000, startupGraceMs: grace });
  sender.addSource((): PendingSend[] =>
    [...w.open].map(([id, openedAt]) => ({
      id,
      wsId: `ws-${id}`,
      openedAt,
      canSend: () => !w.down,
      send: async () => {
        if (w.failing) throw new Error('slack refused');
        w.sent.push(id);
      },
    })),
  );
  return { w, sender, open: (id: string, openedAt = w.now) => (w.open.set(id, openedAt), sender.poke()), done: () => sender.stop() };
}

test('a wait that opens while seen is not sent; leaving sends it once; answering first sends nothing', async () => {
  const { w, sender, open, done } = world(at(12));
  w.seen.add('ws-a');
  open('a');
  await sender.evaluate();
  assert.deepEqual(w.sent, []);
  w.seen.clear();
  sender.poke(); // the focus change
  w.now += 5_000;
  await sender.evaluate();
  await sender.evaluate();
  assert.deepEqual(w.sent, ['a']);
  w.seen.add('ws-b');
  open('b');
  w.open.delete('b'); // answered while he had it in front of him
  w.seen.clear();
  w.now += 5_000;
  await sender.evaluate();
  assert.deepEqual(w.sent, ['a']);
  done();
});

test('quiet hours hold everything; a computer asleep past their end sends each once, oldest first', async () => {
  const { w, sender, open, done } = world(at(22, 30));
  open('late', at(2, 0, 6));
  open('early', at(22, 30));
  w.now = at(3, 0, 6);
  await sender.evaluate();
  assert.deepEqual(w.sent, [], 'nothing at 03:00');
  w.now = at(9, 47, 6); // asleep through 08:00
  await sender.evaluate();
  await sender.evaluate();
  assert.deepEqual(w.sent, ['early', 'late']);
  done();
});

test('a delay runs from leaving; a refused send is tried again; a send that cannot happen now is kept', async () => {
  const { w, sender, open, done } = world(at(12), { waitDelayMin: 10 });
  w.seen.add('ws-a');
  open('a');
  w.now += 30 * min;
  w.seen.clear();
  sender.poke();
  w.now += 9 * min;
  await sender.evaluate();
  assert.deepEqual(w.sent, []);
  w.now += min;
  w.down = true;
  await sender.evaluate();
  w.down = false;
  w.failing = true;
  await sender.evaluate();
  assert.deepEqual(w.sent, []);
  w.failing = false;
  await sender.evaluate();
  assert.deepEqual(w.sent, ['a']);
  done();
});

test('a wait older than the sender (daemon restart) gives the app time to say what is in front of the human', async () => {
  const { w, sender, open, done } = world(at(12), {}, 15_000);
  open('old', at(11));
  await sender.evaluate();
  assert.deepEqual(w.sent, []);
  w.seen.add('ws-old');
  w.now += 16_000;
  await sender.evaluate();
  assert.deepEqual(w.sent, [], 'the app said he is looking at it');
  done();
});

test('« left at » is kept while the item is unlisted, and followed for a workspace not listed yet', async () => {
  const seen = new Set<string>();
  let now = at(12);
  let listed: PendingSend[] = [];
  const sent: string[] = [];
  const sender = createWaitSender({
    isSeen: (ws) => seen.has(ws),
    follow: () => ['ws-a', 'ws-b'],
    settings: () => ({ waitDelayMin: 30, quietStart: '22:00', quietEnd: '08:00' }),
    now: () => now,
    tickMs: 3_600_000,
    startupGraceMs: 0,
  });
  const item = (id: string): PendingSend => ({ id, wsId: `ws-${id}`, openedAt: at(12), send: () => void sent.push(id) });
  sender.addSource(() => listed);
  listed = [item('a')];
  sender.poke();
  listed = []; // a post given up on; `b` not offered yet
  now += 60 * min;
  seen.add('ws-a').add('ws-b');
  sender.poke();
  seen.clear();
  sender.poke();
  now += min;
  listed = [item('a'), item('b')];
  await sender.evaluate();
  assert.deepEqual(sent, [], 'one minute after he left');
  now += 29 * min;
  await sender.evaluate();
  assert.deepEqual(sent, ['a', 'b']);
  sender.stop();
});
