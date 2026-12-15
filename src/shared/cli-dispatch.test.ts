// #904 open point 4 (raised by #902): when the registry (/call) and an old-verb alias (argv rewrite) claim the same `<noun> <verb>`, the REGISTRY wins; an alias covers no host method.
// Pure tests over the real CLI_REGISTRY + a copy of #902's alias table (its real file is not on master); the built-CLI half is src/cli/cli-dispatch.test.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CLI_REGISTRY, PENDING_METHODS, type CliRegistryEntry } from './cli-registry.ts';
import { registryProblems } from './cli-registry-check.ts';
import { HOST_API_METHODS, HOST_PUSH_SUBSCRIPTIONS } from './host-api-split.ts';
import { CLI_ALIASES } from './cli-aliases.ts';
import { aliasProblems, renderDispatchNounHelp, routeInvocation, type DispatchTables, type LegacyAlias } from './cli-dispatch.ts';

const A = (noun: string, verb: string): LegacyAlias => ({ noun, verb });
// #902: the real alias table (src/shared/cli-aliases.ts); the registry is the real one too (#899-#901 merged: repo, ticket, … are registry nouns).
const ALIASES_902: Record<string, LegacyAlias> = CLI_ALIASES;
const entry = (noun: string, verb: string, method: string): CliRegistryEntry => ({ noun, verb, method, args: [], writes: true, secret: false, targetRequired: false, help: `${noun} ${verb}` });
const LATER: CliRegistryEntry[] = [entry('run', 'pause', 'pausePause'), entry('bus', 'set-switches', 'setBusSwitches')];
const tables = (over: Partial<DispatchTables> = {}): DispatchTables => ({ registry: [...CLI_REGISTRY, ...LATER], aliases: ALIASES_902, legacyCommands: new Set(['run', 'fanout', 'browser']), ...over });

test('a registry <noun> <verb> runs through /call whatever an alias says: workspace rename → registry, never the legacy `rename`', () => {
  const r = routeInvocation(['workspace', 'rename', 'br', 'new'], tables());
  assert.deepEqual(r, { route: 'registry', noun: 'workspace', rest: ['rename', 'br', 'new'] });
  // #902: `add-repo` takes the registry entry's args (sameArgs): the OLD name runs through /call too (hint + count kept); `rename` keeps its own code (keepsLegacy: it carries `from`, the registry rename is the human's)
  assert.deepEqual(routeInvocation(['rename', 'br', 'new'], tables()), { route: 'legacy', argv: ['rename', 'br', 'new'], oldName: 'rename' });
  assert.deepEqual(routeInvocation(['add-repo', '/p'], tables()), { route: 'registry', noun: 'repo', rest: ['add', '/p'], oldName: 'add-repo' });
  assert.deepEqual(routeInvocation(['repo', 'add', '/p'], tables()), { route: 'registry', noun: 'repo', rest: ['add', '/p'] });
  assert.deepEqual(routeInvocation(['bus', 'set-switches', 'wake=on'], tables()), { route: 'registry', noun: 'bus', rest: ['set-switches', 'wake=on'] });
});

test('a <noun> <verb> only an alias claims still rewrites to the legacy verb; both spellings of an old name reach the legacy code', () => {
  assert.deepEqual(routeInvocation(['workspace', 'spawn', 'x'], tables()), { route: 'legacy', argv: ['spawn', 'x'] });
  assert.deepEqual(routeInvocation(['bus', 'send', 'a', 'b'], tables()), { route: 'legacy', argv: ['send', 'a', 'b'] });
  assert.deepEqual(routeInvocation(['repo', 'frobnicate'], tables({ registry: CLI_REGISTRY.filter((x) => x.noun !== 'repo' || x.verb !== 'frobnicate') })).route, 'legacy', 'the noun\'s `*` row takes a verb the registry lacks');
  assert.deepEqual(routeInvocation(['repo', 'list'], tables()).route, 'registry', 'a verb the registry has beats the `*` row');
  assert.deepEqual(routeInvocation(['spawn', 'x'], tables()), { route: 'legacy', argv: ['spawn', 'x'], oldName: 'spawn' });
  assert.deepEqual(routeInvocation(['peers'], tables()), { route: 'legacy', argv: ['peers'], oldName: 'peers' });
  // an exact registry verb beats the noun's `*` row too
  assert.equal(routeInvocation(['repo', 'add', '/p'], tables()).route, 'registry');
});

test('an old name whose new spelling the registry serves with the SAME args runs through /call (hint + count kept); with other args it stays legacy', () => {
  const other = tables({ aliases: { ...ALIASES_902, 'add-repo': { noun: 'repo', verb: 'add' } } });
  assert.deepEqual(routeInvocation(['add-repo', '/p'], tables()), { route: 'registry', noun: 'repo', rest: ['add', '/p'], oldName: 'add-repo' });
  assert.deepEqual(routeInvocation(['add-repo', '/p'], other), { route: 'legacy', argv: ['add-repo', '/p'], oldName: 'add-repo' });
});

test('a noun the legacy switch owns falls through for a verb nobody claims (`run status`); a noun it does not own is refused naming registry AND alias verbs', () => {
  assert.deepEqual(routeInvocation(['run', 'status', '--run', 'x'], tables()), { route: 'legacy', argv: ['run', 'status', '--run', 'x'] });
  assert.deepEqual(routeInvocation(['run', 'pause'], tables()), { route: 'registry', noun: 'run', rest: ['pause'] });
  const u = routeInvocation(['workspace', 'bogus'], tables());
  assert.ok(u.route === 'unknown' && /list, create-scratch/.test(u.error) && /spawn/.test(u.error) && /peers/.test(u.error), JSON.stringify(u));
  assert.deepEqual(routeInvocation(['peers', '--help'], tables()).route, 'legacy');
  assert.deepEqual(routeInvocation(['workspace'], tables()), { route: 'noun-help', noun: 'workspace' });
  assert.deepEqual(routeInvocation(['workspace', '--help'], tables()), { route: 'noun-help', noun: 'workspace' });
  assert.deepEqual(routeInvocation([], tables()), { route: 'none' });
});

test('`<noun> --help` lists the registry verbs, then the verbs that still run the older way', () => {
  const page = renderDispatchNounHelp('workspace', tables()) ?? '';
  assert.match(page, /archive/);
  assert.match(page, /Also \(run the older way[^)]*\): [^\n]*spawn[^\n]*peers/);
  assert.equal(renderDispatchNounHelp('nonoun', tables({ registry: CLI_REGISTRY })), undefined, 'a noun the registry does not own: the CLI\'s own page');
});

test('aliasProblems: the real tables agree (#902: sameArgs for add-repo, keepsLegacy for rename); a colliding alias without it is RED', () => {
  assert.deepEqual(aliasProblems({ registry: CLI_REGISTRY, aliases: {} }), []);
  assert.deepEqual(aliasProblems({ registry: CLI_REGISTRY, aliases: ALIASES_902 }), []);
  const p = aliasProblems({ registry: CLI_REGISTRY, aliases: { ...ALIASES_902, rename: A('workspace', 'rename') } });
  assert.equal(p.length, 1, p.join('\n'));
  assert.match(p[0], /alias rename → `workspace rename` collides with a CLI_REGISTRY entry/);
  assert.deepEqual(aliasProblems({ registry: CLI_REGISTRY, aliases: { ...ALIASES_902, rename: A('workspace', 'set-name') } }), []);
  // an old verb that is also a grammar noun, and an alias into a noun `orchestra --help` cannot list
  assert.match(aliasProblems({ registry: CLI_REGISTRY, aliases: { workspace: A('agent', 'x') } }).join(), /also a grammar noun/);
  assert.match(aliasProblems({ registry: CLI_REGISTRY, aliases: { zap: A('nonoun', 'x') } }).join(), /no NOUN_HELP line/);
});

test('an alias covers no host method: PENDING_METHODS shrinks only by a registry entry — dropping a method an old verb serves (addRepo ← add-repo) without registering it is RED', () => {
  const real = { hostMethods: HOST_API_METHODS, pushSubscriptions: HOST_PUSH_SUBSCRIPTIONS, registry: CLI_REGISTRY, pending: PENDING_METHODS };
  assert.deepEqual(registryProblems(real), []);
  const pend = PENDING_METHODS.find((m) => HOST_API_METHODS.includes(m));
  assert.ok(pend, 'at least one host method is still pending');
  const dropped = registryProblems({ ...real, pending: PENDING_METHODS.filter((m) => m !== pend) });
  assert.ok(dropped.some((x) => x.includes(pend!) && /neither/.test(x)), dropped.join('\n'));
  // the registering ticket removes exactly the method it registers: green
  const registered = registryProblems({ ...real, registry: [...CLI_REGISTRY, entry('zz', 'zz', pend!)], pending: PENDING_METHODS.filter((m) => m !== pend) });
  assert.deepEqual(registered, []);
});
