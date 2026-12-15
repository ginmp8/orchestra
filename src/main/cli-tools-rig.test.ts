// #900 criteria 2–4 — `orchestra repo|review|ticket …` driven end to end in-process: the CLI's own `runGrammarCommand` (argv → generated grammar → POST /call body → text / --json,
// exit code, stderr) over the REAL `dispatchCallRequest` (registry check, host-side target resolution, journal) and the REAL `apiHandlers` table the window calls, bundled with
// electron stubbed (as hostd-focus.test.ts does), over real git repos / worktrees in a scratch HOME + ORCHESTRA_HOME. The built-CLI + socket rig is #904's scripts/e2e-cli-grammar.mjs.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { globSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runGrammarCommand } from '../cli/grammar-cmd.ts';

const repoRoot = path.resolve(import.meta.dirname, '../..');
type Fn = (...a: any[]) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Bundle {
  apiHandlers: Record<string, Fn>;
  store: { load: Fn; getWorkspace: Fn; getTicket: Fn; upsertTicket: Fn };
  initPlatform: Fn;
  dispatchCallRequest: Fn;
}

const tmpRoot = realpathSync(mkdtempSync(path.join(process.env.TMPDIR ?? os.tmpdir(), 'cli-tools-rig-')));
const bundles: string[] = [];
const saved = { HOME: process.env.HOME, ORCHESTRA_HOME: process.env.ORCHESTRA_HOME };
after(() => {
  for (const [k, v] of Object.entries(saved)) (v === undefined ? delete process.env[k] : (process.env[k] = v));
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
  writeFileSync(
    entry,
    `export { store } from ${src('store.ts')};\nexport { initPlatform } from ${src('platform/index.ts')};\nexport { apiHandlers } from ${src('api-handlers.ts')};\nexport { dispatchCallRequest } from ${src('call-route-host.ts')};\n`,
  );
  const cacheDir = path.join(repoRoot, 'node_modules', '.cache');
  mkdirSync(cacheDir, { recursive: true });
  const bundle = path.join(cacheDir, `cli-tools-rig-${path.basename(dir)}.cjs`);
  bundles.push(bundle);
  await esbuild.build({ entryPoints: [entry], outfile: bundle, bundle: true, format: 'cjs', platform: 'node', external: ['electron', 'better-sqlite3', 'node-pty'], logLevel: 'silent' });
  process.env.HOME = dir; // workspaces.ts roots its worktrees at os.homedir() when the module loads
  process.env.ORCHESTRA_HOME = path.join(dir, 'home'); // the call journal lives here
  const req = createRequire(bundle);
  const noop = (): void => {};
  const any: object = new Proxy(function () {}, { get: () => noop, apply: () => undefined });
  const eid = req.resolve('electron');
  req.cache[eid] = { id: eid, filename: eid, loaded: true, exports: new Proxy({}, { get: (_t, k) => (k === 'app' ? { getPath: () => dir, on: noop } : any) }) } as unknown as NodeModule;
  return req(bundle) as Bundle;
}

interface Out { exit: number; stdout: string; stderr: string }
interface Rig {
  m: Bundle;
  /** `orchestra <argv…>` as typed in a shell (a human: no session identity). */
  cli(...argv: string[]): Promise<Out>;
  /** `orchestra <argv…> --json`, exit 0 required: the ONE JSON value printed. */
  json(...argv: string[]): Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** The journal as `orchestra log calls --json` reads it. */
  journal(): Promise<Array<{ method: string; target: string | null; outcome: string; reason?: string; caller: string | null }>>;
}

async function rig(): Promise<Rig> {
  const dir = mkdtempSync(path.join(tmpRoot, 'h-'));
  const m = await loadBundle(dir);
  m.initPlatform({ kind: 'electron', broadcast() {}, broadcastPtyData: () => false, canBroadcast: () => true, getUserDataDir: () => dir });
  await m.store.load();
  const cli = (...argv: string[]): Promise<Out> =>
    runGrammarCommand(argv[0]!, argv.slice(1), { post: (_route, body) => m.dispatchCallRequest(body), env: {}, now: () => Date.now(), home: process.env.ORCHESTRA_HOME! });
  const json = async (...argv: string[]): Promise<unknown> => {
    const o = await cli(...argv, '--json');
    assert.equal(o.exit, 0, `orchestra ${argv.join(' ')} → exit ${o.exit}: ${o.stderr}`);
    assert.equal(o.stdout.trim().split('\n').length, 1, 'one JSON value on one line');
    return JSON.parse(o.stdout);
  };
  return { m, cli, json, journal: async () => (await json('log', 'calls')) as never };
}

const paths = (list: Array<{ path: string }>): string[] => list.map((x) => x.path);

test('#900 C2 — `repo add` then `repo list` shows it; branches / default-branch / scripts / reorder / remove follow the same host state', async () => {
  const r = await rig();
  const repo = scratchRepo('listed');
  git(repo, 'branch', 'develop');
  assert.equal((await r.json('repo', 'add', repo)).path, repo);
  assert.deepEqual(paths(await r.json('repo', 'list')), [repo], "what the window's sidebar lists");
  assert.match((await r.cli('repo', 'list')).stdout, /^name\s+defaultBranch|^listed\b/m, 'the plain (non --json) text lists it by name too');
  assert.deepEqual((await r.json('repo', 'branches', repo)).sort(), ['develop', 'main']);
  await r.json('repo', 'default-branch', repo, 'develop');
  assert.equal((await r.json('repo', 'list'))[0].defaultBranch, 'develop');
  const bad = await r.cli('repo', 'default-branch', repo, 'nope');
  assert.equal(bad.exit, 1);
  assert.match(bad.stderr, /does not exist/, 'a failure exits non-zero with the reason on stderr');
  await r.json('repo', 'set-scripts', repo, '--setup', 'echo hi', '--run', 'echo run');
  assert.deepEqual(await r.json('repo', 'scripts', repo), { setup: 'echo hi', run: 'echo run' }, 'the flags folded into the scripts object');
  await r.json('repo', 'set-scripts', repo, '--archive', 'echo bye');
  assert.deepEqual(await r.json('repo', 'scripts', repo), { archive: 'echo bye' }, 'set-scripts REPLACES: a script left out is cleared');
  assert.ok(Array.isArray(await r.json('repo', 'sync-states')));
  const other = scratchRepo('second');
  await r.json('repo', 'add', other);
  await r.json('repo', 'reorder', other, repo);
  assert.deepEqual(paths(await r.json('repo', 'list')), [other, repo], 'reorder is what list shows');
  await r.json('repo', 'remove', other);
  assert.deepEqual(paths(await r.json('repo', 'list')), [repo]);
  assert.match((await r.cli('repo', 'add', path.join(tmpRoot, 'not-a-repo'))).stderr, /not a git repo/);
  const rel = await r.cli('repo', 'add', 'relative/dir');
  assert.equal(rel.exit, 1);
  assert.match(rel.stderr, /must be absolute/, "a relative path would resolve against the HOST's cwd");
});

test("#900 C2 — `review diff <ws>` prints the diff the window's review shows for a scratch change (stats / staged-diff / apply-patch / branches / setup log / switch-branch agree)", async () => {
  const r = await rig();
  const repo = scratchRepo('reviewed');
  await r.json('repo', 'add', repo);
  // the window's "new workspace" button: createWorkspace on the registered repo
  const ws = await r.m.apiHandlers.createWorkspace!({ repoPath: repo });
  writeFileSync(path.join(ws.worktreePath, 'a.txt'), 'one\nTWO\nthree\n');
  writeFileSync(path.join(ws.worktreePath, 'b.txt'), 'new file\n');
  const cli = await r.json('review', 'diff', ws.id, '--scope', 'uncommitted');
  assert.match(cli, /^-two$/m);
  assert.match(cli, /^\+TWO$/m);
  assert.match(cli, /^\+new file$/m, 'an untracked file shows in the review, as in the window');
  assert.equal(cli, await r.m.apiHandlers.getReviewDiff!(ws.id, 'uncommitted'), 'byte-identical to what the review pane calls');
  const gitDiff = git(ws.worktreePath, 'diff', '--no-color', '--', 'a.txt');
  assert.ok(cli.includes(gitDiff.slice(gitDiff.indexOf('@@'))), "the hunk is git's own hunk of the change");
  assert.equal(await r.json('review', 'diff', ws.id), cli, 'no --scope = uncommitted');
  assert.equal(await r.json('review', 'diff', ws.branch), cli, 'the target may be the branch name — resolved by the host');
  assert.equal((await r.cli('review', 'diff', ws.id)).stdout.trimEnd(), cli.trimEnd(), 'the plain text IS the diff');
  assert.equal(await r.json('review', 'staged-diff', ws.id), '', 'nothing staged yet');
  const noTarget = await r.cli('review', 'diff');
  assert.notEqual(noTarget.exit, 0, 'a session-acting command without its target is refused');
  assert.match(noTarget.stderr, /target/);
  const stats = await r.json('review', 'stats', ws.id);
  assert.ok(stats.files >= 1 && stats.additions >= 1 && stats.deletions >= 1, JSON.stringify(stats));
  await r.json('review', 'apply-patch', ws.id, '--mode', 'stage', 'a.txt');
  assert.match(await r.json('review', 'staged-diff', ws.id), /^\+TWO$/m, 'the staged diff now carries the change');
  await r.json('review', 'apply-patch', ws.id, '--mode', 'unstage', 'a.txt');
  assert.equal(await r.json('review', 'staged-diff', ws.id), '');
  await r.json('review', 'apply-patch', ws.id, '--mode', 'stage', '--patch', gitDiff); // a hunk patch, as the pane's line selection sends
  assert.match(await r.json('review', 'staged-diff', ws.id), /^\+TWO$/m, 'a patch is applied to the index');
  assert.match((await r.cli('review', 'apply-patch', ws.id, '--mode', 'stage')).stderr, /--patch .* and \/ or the paths/);
  assert.match((await r.cli('review', 'apply-patch', ws.id, '--mode', 'bogus', 'a.txt')).stderr, /stage or unstage/);
  assert.ok((await r.json('review', 'branches', ws.id)).includes('main'));
  assert.equal(typeof (await r.json('review', 'sizes')), 'object');
  // the setup round trip: scripts on the repo, retry in the workspace, read the log
  await r.json('repo', 'set-scripts', repo, '--setup', 'echo setup-ran');
  await r.json('repo', 'setup-retry', ws.id);
  assert.match(await r.json('repo', 'setup-log', ws.id), /setup-ran/, 'the log of the run the retry started');
  // switch branch: the worktree moves to another branch the repo has
  git(repo, 'branch', 'side');
  assert.equal((await r.json('review', 'switch-branch', ws.id, 'side')).branch, 'side');
  assert.equal(git(ws.worktreePath, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'side', 'git itself agrees');
});

test("#900 C3 — `ticket spawn` from a pinned ticket creates the workspace the window's button would (key-first branch, ticket graduated); `ticket remove` un-pins", async () => {
  const r = await rig();
  const repo = scratchRepo('ticketed');
  await r.json('repo', 'add', repo);
  const pin = (identifier: string, title: string) => r.m.store.upsertTicket({ identifier, url: `https://linear.app/x/issue/${identifier}`, title, pinnedAt: 1 });
  await pin('NMC-7', 'Fix the sidebar');
  await pin('NMC-8', 'Another one');
  assert.deepEqual((await r.json('ticket', 'list')).map((t: { identifier: string }) => t.identifier).sort(), ['NMC-7', 'NMC-8']);
  const spawn = await r.cli('ticket', 'spawn', 'NMC-7', repo);
  // the new workspace's agent cannot start inside this esbuild bundle (no CLI entry file): the host keeps the workspace, graduates the ticket and says so (#227) — the only failure allowed
  if (spawn.exit !== 0) assert.match(spawn.stderr, /the agent failed to start.*was kept, stopped/, 'never a ticket / repo / branch failure');
  const ticket = r.m.store.getTicket('NMC-7');
  assert.ok(ticket.workspaceId, 'the ticket graduated: it names its workspace');
  const ws = r.m.store.getWorkspace(ticket.workspaceId);
  assert.ok(ws, 'the workspace exists');
  assert.equal(ws.repoPath, repo);
  assert.match(ws.branch, /^nmc-7-fix-the-sidebar/, 'branch is key-first, as the button names it');
  const again = await r.cli('ticket', 'spawn', 'NMC-7', repo);
  assert.equal(again.exit, 1);
  assert.match(again.stderr, /already has a workspace/);
  await r.json('ticket', 'remove', 'NMC-8');
  assert.deepEqual((await r.json('ticket', 'list')).map((t: { identifier: string }) => t.identifier), ['NMC-7']);
  assert.match((await r.cli('ticket', 'remove', 'NMC-99')).stderr, /not pinned/);
});

test('#900 C4 — every write leaves one journal line (caller / method / target / ok|refused + reason), reads leave none; `--json` prints one value on every verb', async () => {
  const r = await rig();
  const repo = scratchRepo('journaled');
  assert.deepEqual(await r.journal(), [], 'a fresh host has no calls');
  await r.json('repo', 'add', repo);
  let j = await r.journal();
  assert.deepEqual(j.map((l) => [l.method, l.outcome]), [['addRepo', 'ok']]);
  assert.equal(j[0]!.caller, null, "a human's shell: no caller");
  // reads: none of them journal
  const reads: string[][] = [['repo', 'list'], ['repo', 'sync-states'], ['repo', 'branches', repo], ['repo', 'scripts', repo], ['review', 'sizes'], ['ticket', 'list']];
  for (const argv of reads) await r.json(...argv);
  assert.equal((await r.journal()).length, 1, 'six reads, no new line');
  // a write that fails: a `refused` line carrying the reason
  assert.equal((await r.cli('repo', 'default-branch', repo, 'nope')).exit, 1);
  await r.json('repo', 'set-scripts', repo, '--setup', 'true');
  j = await r.journal();
  assert.deepEqual(j.map((l) => [l.method, l.outcome]), [['addRepo', 'ok'], ['setRepoDefaultBranch', 'refused'], ['setRepoScripts', 'ok']]);
  assert.match(j[1]!.reason!, /does not exist/);
  // a session-acting write: the line names the workspace the HOST resolved from the branch name
  const ws = await r.m.apiHandlers.createWorkspace!({ repoPath: repo });
  await r.json('repo', 'setup-retry', ws.branch);
  j = await r.journal();
  assert.deepEqual([j.at(-1)!.method, j.at(-1)!.target, j.at(-1)!.outcome], ['retrySetup', ws.id, 'ok']);
  // `orchestra log calls --ws X` filters
  assert.deepEqual((await r.json('log', 'calls', '--ws', ws.id)).map((l: { method: string }) => l.method), ['retrySetup']);
  // a failure of any verb exits non-zero with the reason on stderr, with or without --json
  for (const flags of [[], ['--json']]) {
    const o = await r.cli('repo', 'branches', path.join(tmpRoot, 'unknown'), ...flags);
    assert.equal(o.exit, 1);
    assert.match(o.stderr, /unknown repo/);
    assert.equal(o.stdout, '');
  }
});
