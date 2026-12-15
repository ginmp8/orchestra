// #904 — the registry is complete BOTH ways against the host's own lists, and the grammar generated from it is exact. Criterion 6 of the ticket.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CLI_REGISTRY, NOUN_HELP, PENDING_METHODS, registryNouns } from './cli-registry.ts';
import { registryProblems } from './cli-registry-check.ts';
import { HOST_API_METHODS, HOST_PUSH_SUBSCRIPTIONS } from './host-api-split.ts';
import { parseNounInvocation, renderNounHelp, isGrammarNoun } from './cli-grammar.ts';

const real = { hostMethods: HOST_API_METHODS, pushSubscriptions: HOST_PUSH_SUBSCRIPTIONS, registry: CLI_REGISTRY, pending: PENDING_METHODS };

test('6. completeness: every host method / push subscription is registered or pending, every entry names a host method — and a drifted copy is RED', () => {
  assert.deepEqual(registryProblems(real), [], 'the real lists agree');

  // a host method nobody registered nor listed → red, naming it
  const withNewMethod = registryProblems({ ...real, hostMethods: [...HOST_API_METHODS, 'brandNewCapability'] });
  assert.ok(withNewMethod.some((p) => p.includes('brandNewCapability') && /neither/.test(p)), withNewMethod.join('\n'));
  // a push subscription likewise
  const withNewSub = registryProblems({ ...real, pushSubscriptions: [...HOST_PUSH_SUBSCRIPTIONS, 'onBrandNewEvent'] });
  assert.ok(withNewSub.some((p) => p.includes('onBrandNewEvent')), withNewSub.join('\n'));
  // a registered method taken out of the host list = an entry naming no host method → red
  const orphan = registryProblems({ ...real, hostMethods: HOST_API_METHODS.filter((m) => m !== 'archiveWorkspace') });
  assert.ok(orphan.some((p) => p.includes('workspace archive') && /no host method/.test(p)), orphan.join('\n'));
  // an entry invented over a name the host does not have → red
  const invented = registryProblems({ ...real, registry: [...CLI_REGISTRY, { ...CLI_REGISTRY[0], verb: 'ghost', method: 'noSuchHostMethod' }] });
  assert.ok(invented.some((p) => p.includes('noSuchHostMethod')), invented.join('\n'));
  // a pending method that is also registered → red (a consumer must REMOVE what it claims)
  const both = registryProblems({ ...real, pending: [...PENDING_METHODS, 'archiveWorkspace'] });
  assert.ok(both.some((p) => p.includes('archiveWorkspace') && /PENDING/.test(p)), both.join('\n'));
  // a stale pending name → red
  const stale = registryProblems({ ...real, pending: [...PENDING_METHODS, 'removedLongAgo'] });
  assert.ok(stale.some((p) => p.includes('removedLongAgo')));
});

test('frontend-only members are in neither list (the registry never claims a window-bound method)', async () => {
  const { FRONTEND_ONLY_API_METHODS } = await import('./host-api-split.ts');
  const claimed = new Set([...CLI_REGISTRY.map((e) => e.method), ...PENDING_METHODS]);
  for (const m of FRONTEND_ONLY_API_METHODS) assert.ok(!claimed.has(m), m);
});

test('every registered noun has a help line; a noun is a grammar noun', () => {
  for (const n of registryNouns()) {
    assert.ok(NOUN_HELP[n], n);
    assert.ok(isGrammarNoun(n));
  }
  assert.ok(isGrammarNoun('log'));
  assert.ok(!isGrammarNoun('peers'));
});

test('the grammar parses target, positionals, flags and defaults from the registry', () => {
  const ok = (argv: string[]) => parseNounInvocation('workspace', argv);
  assert.deepEqual(ok(['archive', 'abc12345']), { kind: 'call', entry: CLI_REGISTRY.find((e) => e.verb === 'archive'), target: 'abc12345', args: [], json: false });
  const rn = ok(['rename', 'br', 'new-name', '--json']);
  assert.ok(rn.kind === 'call' && rn.target === 'br' && rn.args.join() === 'new-name' && rn.json);
  const rp = ok(['reparent', 'a', '--parent', 'b']);
  assert.ok(rp.kind === 'call' && rp.args[0] === 'b');
  const rp0 = ok(['reparent', 'a']);
  assert.ok(rp0.kind === 'call' && rp0.args.length === 0, 'no --parent: trailing null trimmed → top-level');
  assert.ok((ok(['unread', 'a']) as { args: unknown[] }).args[0] === true);
  assert.ok((ok(['unread', 'a', '--unread=false']) as { args: unknown[] }).args[0] === false);
  assert.ok((ok(['unread', 'a', '--no-unread']) as { args: unknown[] }).args[0] === false);
  const ro = ok(['reorder', 'x', 'y', 'z']);
  assert.ok(ro.kind === 'call' && JSON.stringify(ro.args) === JSON.stringify([['x', 'y', 'z']]));
  // refusals
  for (const bad of [['archive'], ['archive', 'a', 'b'], ['rename', 'a'], ['reorder'], ['nope'], ['archive', 'a', '--bogus'], ['reparent', 'a', '--parent']]) {
    assert.equal(ok(bad).kind, 'error', bad.join(' '));
  }
  assert.match((ok(['archive']) as { error: string }).error, /<target> is required/);
});

test('generated help names every verb with its args, types and help line', () => {
  const text = renderNounHelp('workspace');
  for (const e of CLI_REGISTRY.filter((x) => x.noun === 'workspace')) {
    assert.ok(text.includes(e.verb) && text.includes(e.help), e.verb);
  }
  assert.match(text, /rename <target> <name>/);
  assert.match(text, /reparent <target> \[--parent <workspace>\]/);
});
