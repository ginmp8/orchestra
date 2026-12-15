// #904 open point 4 (raised by #902): when the registry (/call) and an old-verb alias (argv rewrite) claim the same `<noun> <verb>`, the REGISTRY wins; an alias covers no host method.
// Pure tests over the registry AS #904 SHIPPED IT (the `workspace` noun: later tickets' nouns collide with the alias fixtures below) + a copy of #902's alias table (its real file is not on master); the built-CLI half is src/cli/cli-dispatch.test.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CLI_REGISTRY, PENDING_METHODS, type CliRegistryEntry } from './cli-registry.ts';
import { registryProblems } from './cli-registry-check.ts';
import { HOST_API_METHODS, HOST_PUSH_SUBSCRIPTIONS } from './host-api-split.ts';
import { aliasProblems, renderDispatchNounHelp, routeInvocation, type DispatchTables, type LegacyAlias } from './cli-dispatch.ts';

/** The registry as #904 shipped it, and its PENDING list then: every method a later ticket registered (#899/#900/…) is pending again, so the fixtures below keep describing #904's state. */
const R904 = CLI_REGISTRY.filter((e) => e.noun === 'workspace');
const PENDING_AT_904: readonly string[] = [...PENDING_METHODS, ...CLI_REGISTRY.filter((e) => e.noun !== 'workspace').map((e) => e.method)];

// #902's CLI_ALIASES at origin/impl-902 (db32d0e2), verbatim.
const A = (noun: string, verb: string): LegacyAlias => ({ noun, verb });
const ALIASES_902: Record<string, LegacyAlias> = {
  spawn: A('workspace', 'spawn'), peers: A('workspace', 'peers'), whoami: A('workspace', 'whoami'), status: A('workspace', 'status'), rename: A('workspace', 'rename'),
  'set-base': A('workspace', 'set-base'), 'set-repo': A('workspace', 'set-repo'), 'adopt-repo': A('workspace', 'adopt-repo'), attach: A('workspace', 'attach'),
  detach: A('workspace', 'detach'), delete: A('workspace', 'delete'), 'verify-landed': A('workspace', 'verify-landed'), 'reload-skills': A('workspace', 'reload-skills'),
  restart: A('agent', 'restart'), handoff: A('agent', 'handoff'), send: A('bus', 'send'), check: A('bus', 'check'), ack: A('bus', 'ack'), ask: A('bus', 'ask'),
  token: A('bus', 'token'), message: A('bus', 'message'), 'bus-status': A('bus', 'status'), linear: A('ticket', '*'), accounts: A('account', '*'), repos: A('repo', '*'),
  'add-repo': A('repo', 'add'), 'migrate-account': A('account', 'migrate'),
};

// A later ticket's registry: #900/#901 add `run pause`, `repo add`, `bus set-switches`… — nouns the legacy switch also owns.
const entry = (noun: string, verb: string, method: string): CliRegistryEntry => ({ noun, verb, method, args: [], writes: true, secret: false, targetRequired: false, help: `${noun} ${verb}` });
const LATER: CliRegistryEntry[] = [entry('run', 'pause', 'pausePause'), entry('repo', 'add', 'addRepo'), entry('bus', 'set-switches', 'setBusSwitches')];
const tables = (over: Partial<DispatchTables> = {}): DispatchTables => ({ registry: [...R904, ...LATER], aliases: ALIASES_902, legacyCommands: new Set(['run', 'fanout', 'browser']), ...over });

test('a registry <noun> <verb> runs through /call whatever an alias says: workspace rename → registry, never the legacy `rename`', () => {
  const r = routeInvocation(['workspace', 'rename', 'br', 'new'], tables());
  assert.deepEqual(r, { route: 'registry', noun: 'workspace', rest: ['rename', 'br', 'new'] });
  assert.deepEqual(routeInvocation(['repo', 'add', '/p'], tables()), { route: 'registry', noun: 'repo', rest: ['add', '/p'] });
  assert.deepEqual(routeInvocation(['bus', 'set-switches', 'wake=on'], tables()), { route: 'registry', noun: 'bus', rest: ['set-switches', 'wake=on'] });
});

test('a <noun> <verb> only an alias claims still rewrites to the legacy verb; both spellings of an old name reach the legacy code', () => {
  assert.deepEqual(routeInvocation(['workspace', 'spawn', 'x'], tables()), { route: 'legacy', argv: ['spawn', 'x'] });
  assert.deepEqual(routeInvocation(['bus', 'send', 'a', 'b'], tables()), { route: 'legacy', argv: ['send', 'a', 'b'] });
  assert.deepEqual(routeInvocation(['repo', 'list'], tables()), { route: 'legacy', argv: ['repos', 'list'] }, 'the noun\'s `*` row');
  assert.deepEqual(routeInvocation(['spawn', 'x'], tables()), { route: 'legacy', argv: ['spawn', 'x'], oldName: 'spawn' });
  assert.deepEqual(routeInvocation(['peers'], tables()), { route: 'legacy', argv: ['peers'], oldName: 'peers' });
  // an exact registry verb beats the noun's `*` row too
  assert.equal(routeInvocation(['repo', 'add', '/p'], tables()).route, 'registry');
});

test('an old name whose new spelling the registry serves with the SAME args runs through /call (hint + count kept); with other args it stays legacy', () => {
  const same = tables({ aliases: { ...ALIASES_902, 'add-repo': { noun: 'repo', verb: 'add', sameArgs: true } } });
  assert.deepEqual(routeInvocation(['add-repo', '/p'], same), { route: 'registry', noun: 'repo', rest: ['add', '/p'], oldName: 'add-repo' });
  assert.deepEqual(routeInvocation(['add-repo', '/p'], tables()), { route: 'legacy', argv: ['add-repo', '/p'], oldName: 'add-repo' });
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
  assert.equal(renderDispatchNounHelp('ticket', tables({ registry: R904 })), undefined, 'an alias-only noun page is the CLI\'s own');
});

test('aliasProblems: the real tables agree; #902\'s `rename` → `workspace rename` is RED until it picks another spelling or declares sameArgs', () => {
  assert.deepEqual(aliasProblems({ registry: R904, aliases: {} }), []);
  const p = aliasProblems({ registry: R904, aliases: ALIASES_902 });
  assert.equal(p.length, 1, p.join('\n'));
  assert.match(p[0], /alias rename → `workspace rename` collides with a CLI_REGISTRY entry/);
  assert.deepEqual(aliasProblems({ registry: R904, aliases: { ...ALIASES_902, rename: { noun: 'workspace', verb: 'rename', sameArgs: true } } }), []);
  assert.deepEqual(aliasProblems({ registry: R904, aliases: { ...ALIASES_902, rename: A('workspace', 'set-name') } }), []);
  // an old verb that is also a grammar noun, and an alias into a noun `orchestra --help` cannot list
  assert.match(aliasProblems({ registry: R904, aliases: { workspace: A('agent', 'x') } }).join(), /also a grammar noun/);
  assert.match(aliasProblems({ registry: R904, aliases: { zap: A('nonoun', 'x') } }).join(), /no NOUN_HELP line/);
});

test('an alias covers no host method: PENDING_AT_904 shrinks only by a registry entry — dropping a method an old verb serves (addRepo ← add-repo) without registering it is RED', () => {
  const real = { hostMethods: HOST_API_METHODS, pushSubscriptions: HOST_PUSH_SUBSCRIPTIONS, registry: R904, pending: PENDING_AT_904 };
  assert.deepEqual(registryProblems(real), []);
  const dropped = registryProblems({ ...real, pending: PENDING_AT_904.filter((m) => m !== 'addRepo' && m !== 'migrateWorkspaceAccount' && m !== 'restartAgent') });
  for (const m of ['addRepo', 'migrateWorkspaceAccount', 'restartAgent']) assert.ok(dropped.some((x) => x.includes(m) && /neither/.test(x)), `${m}: ${dropped.join('\n')}`);
  // the registering ticket removes exactly the method it registers: green
  const registered = registryProblems({ ...real, registry: [...R904, entry('repo', 'add', 'addRepo')], pending: PENDING_AT_904.filter((m) => m !== 'addRepo') });
  assert.deepEqual(registered, []);
});

// #902: the REAL tables (src/shared/cli-aliases.ts × the registry as it is now) agree; `rename` and `add-repo` keep their own code (keepsLegacy), the grammar spelling goes to the registry.
test('#902 real tables: aliasProblems is empty; rename / add-repo stay legacy, `workspace rename` / `repo add` are the registry\'s', async () => {
  const { CLI_ALIASES } = await import('./cli-aliases.ts');
  const real: DispatchTables = { registry: CLI_REGISTRY, aliases: CLI_ALIASES, legacyCommands: new Set(['run', 'fanout', 'browser']) };
  assert.deepEqual(aliasProblems(real), []);
  assert.deepEqual(routeInvocation(['rename', 'br', 'new'], real), { route: 'legacy', argv: ['rename', 'br', 'new'], oldName: 'rename' });
  assert.deepEqual(routeInvocation(['add-repo', '/p'], real), { route: 'legacy', argv: ['add-repo', '/p'], oldName: 'add-repo' });
  assert.equal(routeInvocation(['workspace', 'rename', 'br', 'new'], real).route, 'registry');
  assert.equal(routeInvocation(['repo', 'add', '/p'], real).route, 'registry');
  assert.deepEqual(routeInvocation(['workspace', 'spawn', 'x'], real), { route: 'legacy', argv: ['spawn', 'x'] });
});
