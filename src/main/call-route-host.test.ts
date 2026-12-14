// #904 — the route's rules over injected deps (the built-CLI → real host flow is scripts/e2e-cli-grammar.mjs, src/cli/cli-grammar.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { callRouteReply, reportedFailure, type CallRouteDeps } from './call-route-host.ts';
import { parseSince } from '../shared/call-journal-format.ts';

const WS = [{ id: 'aaaa1111-0000', branch: 'feat-a', name: 'A' }, { id: 'bbbb2222-0000', branch: 'feat-b', name: 'B' }];
function deps(handlers: Record<string, (...a: unknown[]) => unknown>) {
  const journal: Array<Record<string, unknown>> = [];
  const d: CallRouteDeps = {
    verify: (id, key) => (key === 'good' ? 'ok' : key === 'old' ? 'superseded' : 'unregistered'),
    workspaces: () => WS,
    handlers,
    journal: (l) => journal.push(l),
    now: () => 42,
  };
  return { d, journal };
}

test('a handler that REPORTS a failure is a refusal: not ok, one refused journal line carrying the reason', async () => {
  const { d, journal } = deps({ releaseInboxMessage: () => ({ ok: false, reason: 'not-delivered', remaining: 3 }) });
  const r = await callRouteReply({ method: 'releaseInboxMessage', target: 'feat-a', args: ['hi'] }, d);
  assert.deepEqual(r, { ok: false, error: 'not-delivered (3 remaining)' });
  assert.deepEqual(journal, [{ at: 42, caller: null, method: 'releaseInboxMessage', target: 'aaaa1111-0000', outcome: 'refused', reason: 'not-delivered (3 remaining)' }]);
});

test('reportedFailure: ok:false, a partial release-all error, and plain results', () => {
  assert.equal(reportedFailure({ ok: false, reason: 'gone', remaining: 0 }), 'gone (0 remaining)');
  assert.equal(reportedFailure({ released: 2, remaining: 1, error: 'not-delivered' }), 'released 2, then stopped: not-delivered (1 remaining)');
  assert.equal(reportedFailure({ ok: true, remaining: 1 }), null);
  assert.equal(reportedFailure({ released: 1, remaining: 0 }), null);
  assert.equal(reportedFailure([{ ok: false }]), null);
  assert.equal(reportedFailure(null), null);
});

test('one journal line per write on every path, none per read; the caller comes from the host, never the request', async () => {
  const { d, journal } = deps({ archiveWorkspace: () => undefined, listWorkspaces: () => WS, markSeen: () => { throw new Error('boom'); } });
  assert.deepEqual(await callRouteReply({ id: 'bbbb2222-0000', key: 'good', method: 'archiveWorkspace', target: 'aaaa1111' }, d), { ok: true, result: null });
  assert.equal((await callRouteReply({ method: 'listWorkspaces' }, d)).ok, true);
  assert.equal((await callRouteReply({ method: 'markSeen', target: 'feat-b' }, d)).ok, false); // handler throws
  assert.equal((await callRouteReply({ id: 'bbbb2222-0000', key: 'bad', method: 'archiveWorkspace', target: 'feat-a' }, d)).ok, false); // unvouched
  assert.equal((await callRouteReply({ id: 'bbbb2222-0000', key: 'old', method: 'archiveWorkspace', target: 'feat-a' }, d)).ok, false); // superseded
  assert.equal((await callRouteReply({ method: 'archiveWorkspace' }, d)).ok, false); // no target
  assert.equal((await callRouteReply({ method: 'archiveWorkspace', target: 'nope' }, d)).ok, false); // unknown target
  assert.equal((await callRouteReply({ method: 'deleteWorkspace', target: 'feat-a' }, d)).ok, false); // not a registry entry: no journal
  assert.deepEqual(journal.map((l) => [l.method, l.caller, l.outcome]), [
    ['archiveWorkspace', 'bbbb2222-0000', 'ok'],
    ['markSeen', null, 'refused'],
    ['archiveWorkspace', null, 'refused'],
    ['archiveWorkspace', null, 'refused'],
    ['archiveWorkspace', null, 'refused'],
    ['archiveWorkspace', null, 'refused'],
  ]);
  assert.equal(journal[0].target, 'aaaa1111-0000');
  assert.equal(journal[5].target, 'nope', 'an unresolved target is journaled as given');
});

test('--since: a duration, an ISO date, epoch ms / seconds; a bare small number is refused', () => {
  assert.deepEqual(parseSince('2h', 10_000_000), { ok: true, at: 10_000_000 - 7_200_000 });
  assert.deepEqual(parseSince('1700000000', 0), { ok: true, at: 1_700_000_000_000 });
  assert.deepEqual(parseSince('1700000000000', 0), { ok: true, at: 1_700_000_000_000 });
  assert.equal(parseSince('7', 0).ok, false);
  assert.equal(parseSince('2026-12-14T10:00:00Z', 0).ok, true);
  assert.equal(parseSince('yesterday-ish', 0).ok, false);
});
