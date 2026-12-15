// #904 — the route's rules over injected deps (the built-CLI → real host flow is scripts/e2e-cli-grammar.mjs, src/cli/cli-grammar.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { callRouteReply, reportedFailure, type CallRouteDeps, type CallRefusal, type CallOverride } from './call-route-host.ts';
import { recordHostChannels, resolveHostHandler } from './host-method-table.ts';
import { parseSince } from '../shared/call-journal-format.ts';

const WS = [{ id: 'aaaa1111-0000', branch: 'feat-a', name: 'A' }, { id: 'bbbb2222-0000', branch: 'feat-b', name: 'B' }];
function deps(handlers: Record<string, (...a: unknown[]) => unknown>, refusals: CallRefusal[] = [], overrides: CallOverride[] = []) {
  const journal: Array<Record<string, unknown>> = [];
  const d: CallRouteDeps = {
    verify: (id, key) => (key === 'good' ? 'ok' : key === 'old' ? 'superseded' : 'unregistered'),
    workspaces: () => WS,
    handlerFor: (m) => handlers[m],
    journal: (l) => journal.push(l),
    now: () => 42,
    refusals,
    overrides,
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
  assert.equal((await callRouteReply({ method: 'noSuchHostMethod', target: 'feat-a' }, d)).ok, false); // not a registry entry: no journal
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

test('an agent identity the host cannot resolve is refused, never the human: id alone, key alone; callerWs is \'\' only with NO identity sent', async () => {
  const seen: string[] = [];
  const { d, journal } = deps({ markSeen: () => undefined }, [({ callerWs }) => (seen.push(callerWs), null)]);
  assert.equal((await callRouteReply({ id: 'bbbb2222-0000', method: 'markSeen', target: 'feat-a' }, d)).ok, false);
  assert.equal((await callRouteReply({ key: 'good', method: 'markSeen', target: 'feat-a' }, d)).ok, false);
  assert.deepEqual(seen, [], 'no refusal ran: the identity was refused first');
  assert.equal((await callRouteReply({ method: 'markSeen', target: 'feat-a' }, d)).ok, true);
  assert.equal((await callRouteReply({ id: 'bbbb2222-0000', key: 'good', method: 'markSeen', target: 'feat-a' }, d)).ok, true);
  assert.deepEqual(seen, ['', 'bbbb2222-0000']);
  assert.deepEqual(journal.map((l) => l.outcome), ['refused', 'refused', 'ok', 'ok']);
});

test('a registered refusal refuses the call: nothing runs, one refused journal line with its reason', async () => {
  let ran = 0;
  const { d, journal } = deps({ markSeen: () => { ran++; } }, [({ method, callerWs, target }) => (method === 'markSeen' && callerWs === 'bbbb2222-0000' && target === 'bbbb2222-0000' ? 'no self-approval' : null)]);
  const r = await callRouteReply({ id: 'bbbb2222-0000', key: 'good', method: 'markSeen', target: 'feat-b' }, d);
  assert.deepEqual(r, { ok: false, error: 'no self-approval' });
  assert.equal(ran, 0);
  assert.equal(journal[0].outcome, 'refused');
  assert.equal(journal[0].reason, 'no self-approval');
});

test('registrar-owned host methods (HOST_REGISTRAR_CHANNELS) resolve through the recorded ipc handlers; the table wins; unknown = none', async () => {
  const real: Array<[string, unknown[]]> = [];
  const ipc = { handle: (c: string, fn: (e: unknown, ...a: unknown[]) => unknown) => void real.push([c, [fn]]) };
  const store = new Map<string, (e: any, ...a: any[]) => unknown>();
  recordHostChannels(ipc, () => {
    ipc.handle('pause:overview', async (e, ...a) => ({ event: e, a }));
    ipc.handle('bus:setSwitches', async (_e, patch) => ({ patch }));
  });
  assert.equal(real.length, 2, 'the original handle still ran for each channel');
  const h = resolveHostHandler('pauseOverview', {});
  assert.ok(h, 'pauseOverview is owned by the pause registrar');
  assert.deepEqual(await h!('x'), { event: undefined, a: ['x'] });
  assert.deepEqual(await resolveHostHandler('setBusSwitches', {})!({ a: true }), { patch: { a: true } });
  assert.equal(resolveHostHandler('busSnapshot', {}), undefined, 'a channel nobody registered');
  assert.equal(resolveHostHandler('noSuchThing', {}), undefined);
  assert.equal(resolveHostHandler('pauseOverview', { pauseOverview: () => 'table' })!(), 'table');
  void store;
});

test('/call takes a large body (an inbox text, a long reorder list), like /spawn', async () => {
  const { hookBodyCap, LARGE_BODY_MAX, SMALL_BODY_MAX } = await import('../shared/hook-body-cap.ts');
  assert.equal(hookBodyCap('/call'), LARGE_BODY_MAX);
  assert.equal(hookBodyCap('/whoami'), SMALL_BODY_MAX);
});

test('an override answers INSTEAD of the host handler; its refusal is journaled refused with its error; a human is callerWs \'\'', async () => {
  let ran = 0;
  const seen: string[] = [];
  const ov: CallOverride = ({ method, callerWs, target }) => {
    if (method !== 'markSeen') return null;
    seen.push(callerWs);
    return callerWs === target ? { ok: false, error: 'an agent never answers for its own session' } : { ok: true, result: 'adapted' };
  };
  const { d, journal } = deps({ markSeen: () => { ran++; } }, [], [ov]);
  assert.deepEqual(await callRouteReply({ method: 'markSeen', target: 'feat-a' }, d), { ok: true, result: 'adapted' });
  assert.deepEqual(await callRouteReply({ id: 'aaaa1111-0000', key: 'good', method: 'markSeen', target: 'feat-a' }, d), { ok: false, error: 'an agent never answers for its own session' });
  assert.equal((await callRouteReply({ id: 'aaaa1111-0000', method: 'markSeen', target: 'feat-a' }, d)).ok, false, 'an unresolved agent identity never reaches the override');
  assert.deepEqual(seen, ['', 'aaaa1111-0000']);
  assert.equal(ran, 0, 'the host handler never ran');
  assert.deepEqual(journal.map((l) => [l.caller, l.outcome, l.reason ?? null]), [[null, 'ok', null], ['aaaa1111-0000', 'refused', 'an agent never answers for its own session'], [null, 'refused', 'the host cannot vouch for this session (workspace id and session key must come together) — restart the workspace session']]);
});
