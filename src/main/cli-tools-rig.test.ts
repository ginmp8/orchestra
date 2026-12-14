// #900 criteria 2–4 — the repo / review / ticket registry rows driven against the REAL host handler table (`apiHandlers`, bundled in-process with electron stubbed as
// hostd-focus.test.ts does) over REAL git repos / worktrees, in a scratch HOME. `call()` is the call route's contract for a row: refuse a missing target / required arg,
// then invoke the handler the registry names with `[target, ...args]` — the same handler the window's button invokes. Real route + built CLI: #904's rig clauses, at CONNECT.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { globSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLI_REGISTRY, type CliRegistryEntry } from '../shared/cli-registry.ts';

const repoRoot = path.resolve(import.meta.dirname, '../..');
type Fn = (...a: any[]) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Bundle {
  apiHandlers: Record<string, Fn>;
  store: { load: Fn; workspaces: Array<Record<string, any>>; tickets: Array<Record<string, any>>; getWorkspace: Fn; getTicket: Fn; upsertTicket: Fn };
  initPlatform: Fn;
}

const tmpRoot = realpathSync(mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'cli-tools-rig-')));
const bundles: string[] = [];
const realHome = process.env.HOME;
after(() => {
  if (realHome === undefined) delete process.env.HOME;
  else process.env.HOME = realHome;
  for (const b of bundles) rmSync(b, { force: true });
  rmSync(tmpRoot, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });

function scratchRepo(name: string): string {
  const dir = path.join(tmpRoot, name);
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\nthree\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

async function loadBundle(dir: string): Promise<Bundle> {
  const rq = createRequire(path.join(repoRoot, 'package.json'));
  let esbuild: { build: (o: unknown) => Promise<unknown> };
  try {
    esbuild = rq('esbuild');
  } catch {
    const hit = globSync(path.join(repoRoot, 'node_modules/.pnpm/esbuild@*/node_modules/esbuild'));
    if (!hit.length) throw new Error('esbuild not resolvable — run `pnpm install` (a skip would be a false green)');
    esbuild = rq(hit[0]);
  }
  const src = (f: string): string => JSON.stringify(path.join(repoRoot, 'src/main', f));
  const entry = path.join(dir, 'entry.ts');
  writeFileSync(entry, `export { store } from ${src('store.ts')};\nexport { initPlatform } from ${src('platform/index.ts')};\nexport { apiHandlers } from ${src('api-handlers.ts')};\n`);
  const cacheDir = path.join(repoRoot, 'node_modules', '.cache');
  mkdirSync(cacheDir, { recursive: true });
  const bundle = path.join(cacheDir, `cli-tools-rig-${path.basename(dir)}.cjs`);
  bundles.push(bundle);
  await esbuild.build({ entryPoints: [entry], outfile: bundle, bundle: true, format: 'cjs', platform: 'node', external: ['electron', 'better-sqlite3', 'node-pty'], logLevel: 'silent' });
  process.env.HOME = dir; // workspaces.ts roots its worktrees at os.homedir() when the module loads
  const req = createRequire(bundle);
  const noop = (): void => {};
  const any: object = new Proxy(function () {}, { get: () => noop, apply: () => undefined });
  const eid = req.resolve('electron');
  req.cache[eid] = { id: eid, filename: eid, loaded: true, exports: new Proxy({}, { get: (_t, k) => (k === 'app' ? { getPath: () => dir, on: noop } : any) }) } as unknown as NodeModule;
  return req(bundle) as Bundle;
}

interface Rig {
  m: Bundle;
  /** `orchestra <noun> <verb> [target] args…` as the call route runs it. */
  call(noun: string, verb: string, o?: { target?: string; args?: Record<string, unknown> }): Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  entry(noun: string, verb: string): CliRegistryEntry;
}

async function rig(): Promise<Rig> {
  const dir = mkdtempSync(path.join(tmpRoot, 'h-'));
  const m = await loadBundle(dir);
  m.initPlatform({ kind: 'electron', broadcast() {}, broadcastPtyData: () => false, canBroadcast: () => true, getUserDataDir: () => dir });
  await m.store.load();
  const entry = (noun: string, verb: string): CliRegistryEntry => {
    const e = CLI_REGISTRY.find((x) => x.noun === noun && x.verb === verb);
    assert.ok(e, `registry has "${noun} ${verb}"`);
    return e;
  };
  return {
    m,
    entry,
    async call(noun, verb, o = {}) {
      const e = entry(noun, verb);
      if (e.targetRequired && !o.target) throw new Error(`refused: "${noun} ${verb}" acts on a workspace — name one`);
      const missing = e.args.filter((a) => a.required && o.args?.[a.name] === undefined);
      if (missing.length) throw new Error(`refused: "${noun} ${verb}" needs ${missing.map((a) => a.name).join(', ')}`);
      // the flags / positionals the CLI parsed, laid out in the ENTRY's order — what the call route hands the handler
      const res = await m.apiHandlers[e.method]!(...(e.targetRequired ? [o.target] : []), ...e.args.map((a) => o.args?.[a.name]));
      // `--json` prints ONE JSON value for every verb: the result (undefined = null) must serialise and parse back to what was printed
      const printed = JSON.stringify(res ?? null);
      assert.equal(typeof printed, 'string', `${noun} ${verb}: a result --json can print`);
      assert.equal(JSON.stringify(JSON.parse(printed)), printed, `${noun} ${verb}: the printed value parses back to itself`);
      return res;
    },
  };
}

test('#900 C2 — `repo add` then `repo list` shows it; branches / default-branch / scripts / remove follow the same host state', async () => {
  const r = await rig();
  const repo = scratchRepo('listed');
  git(repo, 'branch', 'develop');
  const added = await r.call('repo', 'add', { args: { absPath: repo } });
  assert.equal(added.path, repo);
  const listed = await r.call('repo', 'list');
  assert.deepEqual(listed.map((x: { path: string }) => x.path), [repo], 'what the window\'s sidebar lists');
  assert.deepEqual((await r.call('repo', 'branches', { args: { repoPath: repo } })).sort(), ['develop', 'main']);
  await r.call('repo', 'default-branch', { args: { repoPath: repo, branch: 'develop' } });
  assert.equal((await r.call('repo', 'list'))[0].defaultBranch, 'develop');
  await assert.rejects(r.call('repo', 'default-branch', { args: { repoPath: repo, branch: 'nope' } }), /does not exist/);
  await r.call('repo', 'set-scripts', { args: { repoPath: repo, scripts: { setup: 'echo hi' } } });
  assert.equal((await r.call('repo', 'scripts', { args: { repoPath: repo } })).setup, 'echo hi');
  assert.ok(Array.isArray(await r.call('repo', 'sync-states')));
  const other = scratchRepo('second');
  await r.call('repo', 'add', { args: { absPath: other } });
  await r.call('repo', 'reorder', { args: { orderedPaths: [other, repo] } });
  assert.deepEqual((await r.call('repo', 'list')).map((x: { path: string }) => x.path), [other, repo], 'reorder is what list shows');
  await r.call('repo', 'remove', { args: { absPath: other } });
  assert.deepEqual((await r.call('repo', 'list')).map((x: { path: string }) => x.path), [repo]);
  await assert.rejects(r.call('repo', 'add', { args: { absPath: path.join(tmpRoot, 'not-a-repo') } }), /not a git repo/);
});

test('#900 C2 — `review diff <ws>` prints the diff the window\'s review shows for a scratch change (and stats / staged-diff / apply-patch / branches agree)', async () => {
  const r = await rig();
  const repo = scratchRepo('reviewed');
  await r.call('repo', 'add', { args: { absPath: repo } });
  // the window's "new workspace" button: createWorkspace on the registered repo
  const ws = await r.m.apiHandlers.createWorkspace!({ repoPath: repo });
  assert.ok(ws.worktreePath);
  writeFileSync(path.join(ws.worktreePath, 'a.txt'), 'one\nTWO\nthree\n');
  writeFileSync(path.join(ws.worktreePath, 'b.txt'), 'new file\n');
  const cli = await r.call('review', 'diff', { target: ws.id, args: { scope: 'uncommitted' } });
  assert.match(cli, /^-two$/m);
  assert.match(cli, /^\+TWO$/m);
  assert.equal(cli, await r.m.apiHandlers.getReviewDiff!(ws.id, 'uncommitted'), 'byte-identical to what the review pane calls');
  const gitDiff = git(ws.worktreePath, 'diff', '--no-color', '--', 'a.txt');
  assert.ok(cli.includes(gitDiff.slice(gitDiff.indexOf('@@'))), "the hunk is git's own hunk of the change");
  assert.equal(await r.call('review', 'diff', { target: ws.id }), cli, 'no --scope = uncommitted');
  assert.equal(await r.call('review', 'staged-diff', { target: ws.id }), '', 'nothing staged yet');
  await assert.rejects(r.call('review', 'diff'), /name one/, 'a session-acting command without its target is refused');
  const stats = await r.call('review', 'stats', { target: ws.id });
  assert.ok(stats.files >= 1 && stats.additions >= 1 && stats.deletions >= 1, JSON.stringify(stats));
  assert.deepEqual(await r.call('review', 'apply-patch', { target: ws.id, args: { input: { mode: 'stage', paths: ['a.txt'] } } }), { status: 'applied' });
  assert.match(await r.call('review', 'staged-diff', { target: ws.id }), /^\+TWO$/m, 'the staged diff now carries the change');
  assert.ok((await r.call('review', 'branches', { target: ws.id })).includes('main'));
  assert.match(cli, /^\+new file$/m, 'an untracked file shows in the review, as in the window');
  // setup script: set it on the repo, retry it in the workspace, read its log — the Setup tab's round trip
  await r.call('repo', 'set-scripts', { args: { repoPath: repo, scripts: { setup: 'echo setup-ran-$ORCHESTRA_BRANCH_MARK' } } });
  await r.call('repo', 'setup-retry', { target: ws.id });
  assert.match(await r.call('repo', 'setup-log', { target: ws.id }), /setup-ran-/, 'the log of the run the retry started');
  // switch branch: the worktree moves to another branch the repo has
  git(repo, 'branch', 'side');
  const switched = await r.call('review', 'switch-branch', { target: ws.id, args: { branch: 'side' } });
  assert.equal(switched.branch, 'side');
  assert.equal(git(ws.worktreePath, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'side', 'git itself agrees');
  await assert.rejects(r.call('review', 'switch-branch', { target: ws.id }), /needs branch/);
  assert.equal(typeof (await r.call('review', 'sizes')), 'object');
});

test('#900 C3 — `ticket spawn` from a pinned ticket creates the workspace the window\'s button would (key-first branch, ticket graduated); `ticket remove` un-pins', async () => {
  const r = await rig();
  const repo = scratchRepo('ticketed');
  await r.call('repo', 'add', { args: { absPath: repo } });
  const pin = (identifier: string, title: string) => r.m.store.upsertTicket({ identifier, url: `https://linear.app/x/issue/${identifier}`, title, pinnedAt: 1 });
  await pin('NMC-7', 'Fix the sidebar');
  await pin('NMC-8', 'Another one');
  assert.deepEqual((await r.call('ticket', 'list')).map((t: { identifier: string }) => t.identifier).sort(), ['NMC-7', 'NMC-8']);
  let spawned: { workspaceId: string } | undefined;
  try {
    spawned = await r.call('ticket', 'spawn', { args: { identifier: 'NMC-7', repoPath: repo } });
  } catch (e) {
    // the new workspace's agent cannot start inside this esbuild bundle (no CLI entry file) — the host keeps the workspace + graduates the ticket either way (#227)
    assert.match((e as Error).message, /the agent failed to start.*was kept, stopped/, 'only the in-bundle agent start may fail — never the ticket / repo / branch steps');
  }
  const ticket = r.m.store.getTicket('NMC-7');
  assert.ok(ticket.workspaceId, 'the ticket graduated: it names its workspace');
  const ws = r.m.store.getWorkspace(ticket.workspaceId);
  assert.ok(ws, 'the workspace exists');
  if (spawned) assert.equal(spawned.workspaceId, ws.id);
  assert.equal(ws.repoPath, repo);
  assert.match(ws.branch, /^nmc-7-fix-the-sidebar/, 'branch is key-first, as the button names it');
  await assert.rejects(r.call('ticket', 'spawn', { args: { identifier: 'NMC-7', repoPath: repo } }), /already has a workspace/);
  await r.call('ticket', 'remove', { args: { identifier: 'NMC-8' } });
  assert.deepEqual((await r.call('ticket', 'list')).map((t: { identifier: string }) => t.identifier), ['NMC-7']);
  await assert.rejects(r.call('ticket', 'remove', { args: { identifier: 'NMC-99' } }), /not pinned/);
});

test('#900 C4 — `--json` on all: every read row\'s result survives JSON (one value to print), a refusal is a thrown reason (stderr + non-zero)', async () => {
  const r = await rig();
  const repo = scratchRepo('json');
  await r.call('repo', 'add', { args: { absPath: repo } });
  // (call() itself checks every result of every test above/below prints as one JSON value; these are the reads with no other test)
  for (const [noun, verb, args] of [['repo', 'list', {}], ['repo', 'sync-states', {}], ['repo', 'branches', { repoPath: repo }], ['repo', 'scripts', { repoPath: repo }], ['review', 'sizes', {}], ['ticket', 'list', {}]] as const) {
    await r.call(noun, verb, { args });
  }
  await assert.rejects(r.call('review', 'send', { target: undefined, args: { prompt: 'x' } }), /name one/, 'a session-acting write without its target is refused');
  await assert.rejects(r.call('repo', 'branches', { args: { repoPath: path.join(tmpRoot, 'unknown') } }), /unknown repo/);
});
