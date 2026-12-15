// #900 criterion 1 + the static half of criterion 4 — the repo / review / ticket rows of the CLI registry: one entry per host method, the PENDING list loses exactly them,
// each row's arity matches the REAL `OrchestraAPI` member (read off ipc.ts with the TypeScript compiler), writes / `--json` flags are the ones the call route journals / prints.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { HOST_API_METHODS, HOST_PUSH_SUBSCRIPTIONS } from './host-api-split.ts';
import { CLI_REGISTRY, PENDING_METHODS } from './cli-registry.ts';
import { TOOLS_REGISTRY_ENTRIES } from './cli-registry-tools.ts';

const root = path.resolve(import.meta.dirname, '../..');
const ts = createRequire(import.meta.url)('typescript') as typeof import('typescript');

/** The ticket's list, verbatim: repo (add, remove, list, reorder, sync base, branches, default branch, setup scripts get / set, retry setup, setup log, sync states),
 *  review (diff stats, worktree sizes, review diff, staged diff, apply review patch, send review to an agent, find / fix CI checks, branches of a workspace, switch branch),
 *  ticket (list, refresh, remove, spawn from a ticket). */
const REPO = ['addRepo', 'removeRepo', 'listRepos', 'reorderRepos', 'syncRepoBase', 'listRepoBranches', 'setRepoDefaultBranch', 'getRepoScripts', 'setRepoScripts', 'retrySetup', 'readSetupLog', 'listRepoSyncStates'];
const REVIEW = ['getDiffStats', 'getWorktreeSizes', 'getReviewDiff', 'getStagedDiff', 'applyReviewPatch', 'sendReviewToAgent', 'findChecks', 'fixChecks', 'listBranches', 'switchBranch'];
const TICKET = ['listTickets', 'refreshTickets', 'removeTicket', 'spawnFromTicket'];
const MINE = [...REPO, ...REVIEW, ...TICKET];
const WRITES = ['addRepo', 'removeRepo', 'reorderRepos', 'syncRepoBase', 'setRepoDefaultBranch', 'setRepoScripts', 'retrySetup', 'applyReviewPatch', 'sendReviewToAgent', 'fixChecks', 'switchBranch', 'refreshTickets', 'removeTicket', 'spawnFromTicket'];

function apiParams(): Map<string, string[]> {
  const sf = ts.createSourceFile('ipc.ts', fs.readFileSync(path.join(root, 'src/shared/ipc.ts'), 'utf8'), ts.ScriptTarget.Latest, true);
  const out = new Map<string, string[]>();
  sf.forEachChild((n) => {
    if (!ts.isInterfaceDeclaration(n) || n.name.text !== 'OrchestraAPI') return;
    for (const m of n.members) if (ts.isPropertySignature(m) && m.type && ts.isFunctionTypeNode(m.type)) out.set(m.name.getText(), m.type.parameters.map((p) => p.name.getText()));
  });
  return out;
}

test('#900 C1 — each repo / review / ticket verb is ONE registry entry on a host method, and the PENDING list lost exactly those methods', () => {
  assert.equal(TOOLS_REGISTRY_ENTRIES.length, MINE.length, 'one entry per method of the ticket');
  assert.deepEqual([...TOOLS_REGISTRY_ENTRIES.map((e) => e.method)].sort(), [...MINE].sort(), 'exactly the ticket methods — none missing, none extra');
  assert.equal(new Set(TOOLS_REGISTRY_ENTRIES.map((e) => `${e.noun} ${e.verb}`)).size, MINE.length, 'no two entries share a verb');
  assert.deepEqual([...new Set(TOOLS_REGISTRY_ENTRIES.map((e) => e.noun))].sort(), ['repo', 'review', 'ticket']);
  for (const [noun, methods] of [['repo', REPO], ['review', REVIEW], ['ticket', TICKET]] as const) {
    assert.deepEqual(TOOLS_REGISTRY_ENTRIES.filter((e) => e.noun === noun).map((e) => e.method).sort(), [...methods].sort(), `${noun} noun`);
  }
  for (const m of MINE) {
    assert.ok(HOST_API_METHODS.includes(m), `${m} is a host method (a registry entry must name one)`);
    assert.ok(CLI_REGISTRY.some((e) => e.method === m), `${m} is in CLI_REGISTRY`);
    assert.ok(!PENDING_METHODS.includes(m), `${m} left PENDING_METHODS (c-pending: registered xor pending)`);
  }
  // nothing else of the repo / ticket families was swept in or left behind by accident: the push subscriptions are not #900's: #898 registers them as `watch` entries
  for (const s of ['onReposUpdate', 'onRepoSyncState', 'onTicketsUpdate']) {
    assert.ok(HOST_PUSH_SUBSCRIPTIONS.includes(s));
    assert.ok(!TOOLS_REGISTRY_ENTRIES.some((e) => e.method === s), `${s} is not claimed by #900`);
    assert.ok(CLI_REGISTRY.some((e) => e.noun === 'watch' && e.method === s) && !PENDING_METHODS.includes(s), `${s} is a #898 watch entry, not pending`);
  }
  // registered xor pending, over everything the ticket owns; and the registry holds each of its rows exactly once
  for (const m of MINE) assert.equal(CLI_REGISTRY.filter((e) => e.method === m).length, 1, `${m} registered exactly once`);
});

/** The two OBJECT parameters the registry's arg types cannot carry: their flags are folded back by src/main/call-tools-overrides.ts (own test). */
const FOLDED: Record<string, string[]> = { setRepoScripts: ['repoPath', 'setup', 'run', 'archive'], applyReviewPatch: ['target', 'mode', 'patch', 'paths'] };

test("#900 C1 — every row's args + target match the real OrchestraAPI member's parameters (a wrong order = a call the host handler mis-reads)", () => {
  const params = apiParams();
  for (const e of TOOLS_REGISTRY_ENTRIES) {
    const p = params.get(e.method);
    assert.ok(p, `${e.method} is an OrchestraAPI member`);
    const names = e.args.map((a) => a.name);
    if (e.targetRequired) {
      assert.equal(p[0], 'id', `${e.method}: the target is the workspace id, first`);
      assert.deepEqual(e.args[0], { name: 'target', type: 'workspace', required: true, positional: true }, `${e.verb}: args[0] is the target`);
    } else assert.ok(!names.includes('target'), `${e.verb}: no target arg on a row that takes none`);
    const expected = FOLDED[e.method] ?? (e.targetRequired ? ['target', ...p.slice(1)] : p);
    assert.deepEqual(names, expected, `${e.noun} ${e.verb}: arg names + order = the parameters of ${e.method}`);
    assert.ok(e.help.length > 8 && !e.help.includes('\n'), `${e.noun} ${e.verb} has a one-line help`);
    assert.equal(e.secret, false);
    // optional flags carry the default the route fills in (null = "not given")
    for (const a of e.args.filter((x) => !x.required)) assert.notEqual(a.default, undefined, `${e.verb} --${a.name} has a default`);
  }
  for (const [m, target] of [['getDiffStats', true], ['getReviewDiff', true], ['switchBranch', true], ['retrySetup', true], ['readSetupLog', true], ['addRepo', false], ['spawnFromTicket', false], ['getWorktreeSizes', false]] as const) {
    assert.equal(TOOLS_REGISTRY_ENTRIES.find((e) => e.method === m)!.targetRequired, target, `${m} targetRequired`);
  }
});

test('#900 C4 — the rows that change host state are `writes` (the call route journals exactly those), reads are not', () => {
  for (const e of TOOLS_REGISTRY_ENTRIES) assert.equal(e.writes, WRITES.includes(e.method), `${e.noun} ${e.verb} (${e.method}) writes=${e.writes}`);
});
