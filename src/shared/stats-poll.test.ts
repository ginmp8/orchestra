import test from 'node:test';
import assert from 'node:assert/strict';
import { pickStatsIds, type StatsPollMark } from './stats-poll.ts';

test('an idle worktree asked recently is skipped; running, never-asked, status-changed and stale ones are asked; archived never', () => {
  const now = 1_000_000;
  const last = new Map<string, StatsPollMark>([
    ['idle-fresh', { at: now - 10_000, status: 'idle' }],
    ['idle-stale', { at: now - 130_000, status: 'idle' }],
    ['just-idle', { at: now - 8_000, status: 'running' }],
    ['running', { at: now - 8_000, status: 'running' }],
  ]);
  const rows = [
    { id: 'idle-fresh', status: 'idle' }, { id: 'idle-stale', status: 'idle' }, { id: 'just-idle', status: 'idle' },
    { id: 'running', status: 'running' }, { id: 'new', status: 'idle' }, { id: 'gone', status: 'idle', archived: true },
  ];
  assert.deepEqual(pickStatsIds(rows, last, now), ['idle-stale', 'just-idle', 'running', 'new']);
});

test('128 rows, 124 idle: one steady poll asks 4, not 128', () => {
  const now = 5_000_000;
  const rows = Array.from({ length: 128 }, (_, i) => ({ id: `w${i}`, status: i < 4 ? 'running' : 'idle' }));
  const last = new Map(rows.map((r) => [r.id, { at: now - 8_000, status: r.status }] as const));
  assert.equal(pickStatsIds(rows, last, now).length, 4);
});
