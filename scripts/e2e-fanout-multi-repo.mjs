// ONE BOUCLE OVER SEVERAL REPOSITORIES (`orchestra fanout run --repos`), end to end on the real host: a metarepo with its stacks.config, two repositories with different target branches (develop / main), the REAL `orchestra fanout run`
// as a no-agent workspace's command on a windowless host (scripts/fanout-hostd-host.mjs: the real hooks server, store, bus, workspaces, git worktrees and fanout wiring). The fakes: GitHub (a `gh` on PATH served by FakeForge per
// repository, over bare git repositories that really receive the merge commits) and the agents' brains — this script writes the plan, commits, nominates and records as each member, with the BUILT CLI and that member's own session key.
//   refusals     an unknown stack, a missing target branch, --repos with --repo: refused before any agent
//   plan         both repositories read; a ticket with no repository, a path of the other repository and a dependency across two are refused by `plan submit`
//   spawn        each implementer and reviewer in a worktree of ITS repository, cut from ITS branch; an unknown repository is cloned and registered, a registered one reused
//   delivery     two pull requests (both #1), each into its repository and branch, each merged there and nowhere else; the loop is killed and restarted in between
//   report       the report and `fanout audit` name each pull request's repository
// Run: pnpm run test:fanout-multi-repo (builds dist-electron/cli.js first). Last line: `FANOUT MULTI-REPO: ALL PASS|RED …`.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(process.env.RIG_REPO ?? path.join(HERE, '..'));
const REAL_HOME = os.homedir();
const tmpHome = path.join(REAL_HOME, '.cache', 'e2e-fanout-multi-repo', `${process.pid}-${Date.now().toString(36)}`);
const live = [path.join(REAL_HOME, '.orchestra'), path.join(REAL_HOME, '.claude'), path.join(REAL_HOME, '.claude-mc'), path.join(REAL_HOME, '.config')];
if (live.some((l) => (tmpHome + path.sep).startsWith(l + path.sep) || l.startsWith(tmpHome + path.sep))) { console.error(`SAFETY: refusing scratch path ${tmpHome}`); process.exit(2); }
const OHOME = path.join(tmpHome, '.orchestra');
const RUNDIR = path.join(tmpHome, 'run');
const BIN = path.join(tmpHome, 'bin');
for (const d of [OHOME, RUNDIR, BIN, path.join(OHOME, 'noagent')]) fs.mkdirSync(d, { recursive: true });
fs.chmodSync(RUNDIR, 0o700);
for (const k of Object.keys(process.env)) if (/^(ORCHESTRA_|CLAUDE_CONFIG_DIR|CLAUDECODE|CLAUDE_CODE_|GIT_)/.test(k)) delete process.env[k];
process.env.ORCHESTRA_HOME = OHOME;
process.env.HOME = tmpHome;
process.env.XDG_RUNTIME_DIR = RUNDIR;
process.env.ORCHESTRA_AGENT_TMP_BASE = 'off';
process.env.PATH = `${BIN}:${process.env.PATH}`;
const CLI = path.join(REPO, 'dist-electron', 'cli.js');
if (!fs.existsSync(CLI)) { console.error(`NO CLI BUNDLE at ${CLI} (pnpm run build:cli)`); process.exit(3); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let checks = 0;
const failed = [];
function check(name, ok, detail) {
  checks++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === undefined ? '' : ` — ${typeof detail === 'string' ? detail.slice(-900) : JSON.stringify(detail).slice(0, 900)}`}`);
  if (!ok) failed.push(name);
  return ok;
}
async function waitFor(fn, ms, what, step = 200) {
  const t0 = Date.now(); let last;
  while (Date.now() - t0 < ms) { try { last = await fn(); if (last) return last; } catch (e) { last = e; } await sleep(step); }
  throw new Error(`timeout ${ms}ms waiting for ${what}${last instanceof Error ? `: ${last.message}` : ''}`);
}
const jsonl = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

// ── the repositories: bare "GitHub" remotes, reached through git's insteadOf so every clone keeps a github.com origin ──
const remote = (slug) => path.join(tmpHome, 'remotes', `${slug}.git`);
const SLUGS = ['acme/app', 'acme/design', 'acme/meta'];
fs.writeFileSync(path.join(tmpHome, '.gitconfig'), ['[user]', '\tname = rig', '\temail = rig@example.invalid', '[init]', '\tdefaultBranch = main',
  ...SLUGS.flatMap((s) => [`[url "file://${remote(s)}"]`, `\tinsteadOf = https://github.com/${s}.git`, `\tinsteadOf = git@github.com:${s}.git`])].join('\n') + '\n');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function seed(slug, branches, files) {
  fs.mkdirSync(remote(slug), { recursive: true });
  git(remote(slug), 'init', '-q', '--bare', '-b', branches[0]);
  const w = path.join(tmpHome, 'seed', slug);
  fs.mkdirSync(w, { recursive: true });
  git(w, 'init', '-q', '-b', branches[0]);
  for (const [f, body] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(w, f)), { recursive: true }); fs.writeFileSync(path.join(w, f), body); }
  git(w, 'add', '.'); git(w, 'commit', '-q', '-m', 'seed');
  for (const b of branches) git(w, 'push', '-q', remote(slug), `HEAD:refs/heads/${b}`);
}
seed('acme/app', ['develop', 'main'], { 'src/app.ts': 'export const app = 1;\n' }); // `main` = production: nothing may ever merge there
seed('acme/design', ['main'], { 'src/button.ts': 'export const button = 1;\n' });
seed('acme/meta', ['main'], { 'stacks.config': '[stack "risk"]\n\tpath = risk\n\turl = git@github.com:acme/app.git\n\tbranch = develop\n[stack "design-system"]\n\tpath = design-system\n\turl = https://github.com/acme/design.git\n\tbranch = main\n', 'README.md': '# meta\n' });
const meta = path.join(tmpHome, 'metarepo');
git(tmpHome, 'clone', '-q', 'https://github.com/acme/meta.git', meta);
const handDesign = path.join(tmpHome, 'hand', 'design'); // one repository already registered by hand
git(tmpHome, 'clone', '-q', 'https://github.com/acme/design.git', handDesign);
const tip = (slug, branch) => git(remote(slug), 'rev-parse', `refs/heads/${branch}`);
const START = { develop: tip('acme/app', 'develop'), appMain: tip('acme/app', 'main'), design: tip('acme/design', 'main') };

// ── the fake GitHub: one FakeForge per repository, its branch heads read from the bare repository, a merge made there for real ──
const { FakeForge } = await import(`${REPO}/src/shared/fanout-loop-live-fake-gh.ts`);
class BareHeads extends Map {
  constructor(dir) { super(); this.dir = dir; }
  get(b) { try { return git(this.dir, 'rev-parse', '--verify', '--quiet', `refs/heads/${b}`); } catch { return undefined; } }
  has(b) { return this.get(b) !== undefined; }
  set() { return this; }
}
const forges = {};
for (const slug of ['acme/app', 'acme/design', 'acme/meta']) {
  const bare = remote(slug);
  forges[slug] = new FakeForge({
    heads: new BareHeads(bare),
    onMerge: ({ base, head }) => {
      const into = git(bare, 'rev-parse', `refs/heads/${base}`);
      const tree = git(bare, 'merge-tree', '--write-tree', into, head).split('\n')[0];
      const c = git(bare, 'commit-tree', tree, '-p', into, '-p', head, '-m', `merge ${head.slice(0, 8)} into ${base}`);
      git(bare, 'update-ref', `refs/heads/${base}`, c);
      return c;
    },
    contains: (base, head) => { try { git(bare, 'merge-base', '--is-ancestor', base, head); return true; } catch { return false; } },
  });
  forges[slug].ciMs = 0;
}
const ghLog = [];
function slugOf(argv, cwd) {
  const i = argv.findIndex((a) => a === '--repo' || a === '-R');
  if (i >= 0) return argv[i + 1];
  const api = argv[0] === 'api' ? /^repos\/([^/]+\/[^/]+)\//.exec(argv.find((a) => a.startsWith('repos/')) ?? '') : null;
  if (api) return api[1];
  try { return /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(git(cwd, 'config', '--get', 'remote.origin.url'))?.[1] ?? null; } catch { return null; }
}
const ghSock = path.join(RUNDIR, 'gh.sock');
const ghServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', async () => {
    const { argv, cwd } = JSON.parse(body);
    const slug = slugOf(argv, cwd);
    ghLog.push({ slug, argv });
    let out = { code: 1, stdout: '', stderr: `fake gh: no repository for ${argv.join(' ')} in ${cwd}` };
    if (argv[0] === 'api' && argv.some((a) => /\/contents(\/|\?|$)/.test(a))) out = { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
    else if (slug && forges[slug]) { try { out = await forges[slug].gh(argv); } catch (e) { out = { code: 1, stdout: '', stderr: String(e?.stack ?? e) }; } }
    res.end(JSON.stringify(out));
  });
});
await new Promise((r) => ghServer.listen(ghSock, r));
fs.writeFileSync(path.join(BIN, 'gh'), `#!/usr/bin/env node
const http = require('node:http');
const { execFileSync } = require('node:child_process');
const argv = process.argv.slice(2);
if (argv[0] === 'repo' && argv[1] === 'clone') {
  const extra = argv.slice(4).filter((a) => a !== '--');
  execFileSync('git', ['clone', '-q', ...extra, 'https://github.com/' + argv[2] + '.git', argv[3]], { stdio: 'inherit' });
  process.exit(0);
}
const body = JSON.stringify({ argv, cwd: process.cwd() });
const req = http.request({ socketPath: ${JSON.stringify(ghSock)}, path: '/', method: 'POST' }, (res) => {
  let b = '';
  res.on('data', (c) => (b += c));
  res.on('end', () => { const o = JSON.parse(b); process.stdout.write(o.stdout); process.stderr.write(o.stderr); process.exitCode = o.code; });
});
req.end(body);
`, { mode: 0o755 });

// ── the store: the metarepo, the hand-registered clone, and the no-agent coordinators (one Boucle + one per refusal), each a worktree of the metarepo ──
const RUN = 'ws-loop';
const LOG = (id) => path.join(tmpHome, `${id}.log`);
const RC = (id) => path.join(tmpHome, `${id}.rc`);
const OUT = (id) => path.join(tmpHome, `${id}.out`);
const FLAGS = (id) => path.join(tmpHome, `${id}.flags`); // read at each start of the command: the restart arms change them
const command = (id, flags) => { fs.writeFileSync(FLAGS(id), flags); return `${process.execPath} ${CLI} fanout run $(cat ${FLAGS(id)}) >> ${OUT(id)} 2>> ${LOG(id)}; echo $? >> ${RC(id)}`; };
const row = (id, flags) => {
  const wt = path.join(tmpHome, 'wt', id);
  fs.mkdirSync(path.dirname(wt), { recursive: true });
  git(meta, 'worktree', 'add', '-q', '-b', id, wt);
  return { id, name: id, branch: id, baseBranch: 'main', repoPath: meta, worktreePath: wt, createdAt: Date.now() - 3_600_000, agent: 'claude', status: 'idle', kind: 'scratch', hasInput: true, branchManuallySet: true, noAgent: true, ownsRun: true, delegates: true, runCommand: command(id, flags) };
};
const BAD = { 'ws-unknown': '--tickets NMC-1 --repos risk,nope', 'ws-nobranch': '--tickets NMC-1 --repos risk@gone,design-system', 'ws-both': '--tickets NMC-1 --repos risk --repo acme/app' };
const workspaces = [row(RUN, '--tickets NMC-1,NMC-2 --repos risk,design-system'), ...Object.entries(BAD).map(([id, f]) => row(id, f))];
const storeDir = path.join(tmpHome, 'orchestra');
fs.mkdirSync(storeDir, { recursive: true });
fs.symlinkSync(tmpHome, path.join(OHOME, 'userData')); // where the CLI reads the app's store.json under an ORCHESTRA_HOME
fs.writeFileSync(path.join(storeDir, 'store.json'), JSON.stringify({
  repos: [{ path: meta, name: 'metarepo', defaultBranch: 'main', remoteUrl: 'https://github.com/acme/meta' }, { path: handDesign, name: 'design', defaultBranch: 'main', remoteUrl: 'https://github.com/acme/design' }],
  workspaces, accounts: [], busSwitches: { wake: true, askGate: true, liveness: true, fencing: true, capability: true, receipts: true, pause: true, dockerRelay: false, memoryCap: false },
}, null, 2));
const storeNow = () => { for (const f of [path.join(storeDir, 'store.json'), path.join(OHOME, 'store.json')]) if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8')); return { repos: [], workspaces: [] }; };

// ── the windowless host ──
const READY = path.join(tmpHome, 'host-ready.json');
const TURNS = path.join(tmpHome, 'turns.jsonl');
const KEYS = path.join(tmpHome, 'keys.jsonl');
const hostLog = fs.openSync(path.join(tmpHome, 'host.log'), 'w');
const host = spawn(process.execPath, ['--experimental-strip-types', '--import', path.join(HERE, '.r2-register.mjs'), path.join(HERE, 'fanout-hostd-host.mjs')], {
  env: { PATH: process.env.PATH, HOME: tmpHome, ORCHESTRA_HOME: OHOME, XDG_RUNTIME_DIR: RUNDIR, ORCHESTRA_AGENT_TMP_BASE: 'off', HOSTD_REPO: REPO, HOSTD_READY: READY, HOSTD_TURNS: TURNS, HOSTD_KEYS: KEYS },
  stdio: ['ignore', hostLog, hostLog],
});
let sock = '';
function cleanup() {
  try { host.kill('SIGKILL'); } catch { /* gone */ }
  for (const f of fs.existsSync(path.join(OHOME, 'noagent')) ? fs.readdirSync(path.join(OHOME, 'noagent')) : []) { try { process.kill(-JSON.parse(read(path.join(OHOME, 'noagent', f))).pid, 'SIGKILL'); } catch { /* gone */ } }
  if (!process.env.MULTI_RIG_KEEP) fs.rmSync(tmpHome, { recursive: true, force: true }); else console.log(`kept: ${tmpHome}`);
}
function post(route, body) {
  return new Promise((resolve) => {
    const payload = JSON.stringify(body);
    const r = http.request({ socketPath: sock, path: route, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }, timeout: 20_000 }, (res) => { let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => { try { resolve(JSON.parse(b)); } catch { resolve({ ok: false }); } }); });
    r.on('error', (e) => resolve({ ok: false, error: e.message })); r.end(payload);
  });
}
/** the built CLI as a member (its id + the session key the host registered at its start), ASYNC: the fake `gh` is served by this process */
function orch(args, { ws = null, cwd = tmpHome, input = null } = {}) {
  const key = ws ? jsonl(KEYS).filter((k) => k.wsId === ws).at(-1)?.key : null;
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [CLI, ...args], { cwd, env: { PATH: process.env.PATH, HOME: tmpHome, ORCHESTRA_HOME: OHOME, XDG_RUNTIME_DIR: RUNDIR, ORCHESTRA_SOCK: sock, ...(ws ? { ORCHESTRA_WS_ID: ws, ORCHESTRA_RUN_ID: RUN } : {}), ...(key ? { ORCHESTRA_SESSION_KEY: key } : {}) } });
    let stdout = '', stderr = '';
    c.stdout.on('data', (d) => (stdout += d)); c.stderr.on('data', (d) => (stderr += d));
    c.on('close', (code) => resolve({ code, stdout, stderr, out: `${stdout}${stderr}` }));
    if (input !== null) c.stdin.end(input); else c.stdin.end();
  });
}
const state = () => { try { return JSON.parse(read(path.join(OHOME, 'fanout', RUN, 'state.json'))); } catch { return null; } };
const loopSide = () => read(path.join(OHOME, 'fanout', RUN, 'loop.json'));
const wsOf = (id) => storeNow().workspaces.find((w) => w.id === id);
const commonDir = (wt) => path.resolve(wt, git(wt, 'rev-parse', '--git-common-dir'));
const repoDirOf = (wt) => path.dirname(commonDir(wt));
const real = (p) => fs.realpathSync(p);
const turnOf = (pred) => jsonl(TURNS).find(pred);
const tail = () => `${read(LOG(RUN)).split('\n').slice(-25).join('\n')}\n--host--\n${read(path.join(tmpHome, 'host.log')).split('\n').slice(-12).join('\n')}`;

try {
  await waitFor(() => { if (host.exitCode !== null) throw new Error(read(path.join(tmpHome, 'host.log')).slice(-800)); try { sock = JSON.parse(read(READY)).sock; return true; } catch { return false; } }, 60_000, 'the host to listen', 100);

  // ── refusals: before any agent ──
  for (const [id, want] of [['ws-unknown', /\[run-repos\] unknown stack "nope"[^\n]*risk, design-system/], ['ws-nobranch', /\[run-repo-target\] acme\/app has no branch gone/], ['ws-both', /\[run-repos\] pass --repo \(one repository\) OR --repos/]]) {
    await post('/noagent/start', { id });
    const rc = await waitFor(() => read(RC(id)).trim(), 120_000, `${id} to exit`);
    check(`refused ${id}: exit 2 with its reason`, rc === '2' && want.test(read(LOG(id))), `rc=${rc} ${read(LOG(id))}`);
  }
  check('refusals started no agent', jsonl(TURNS).length === 0 && storeNow().workspaces.length === workspaces.length, jsonl(TURNS));

  // ── the launch ──
  const started = await post('/noagent/start', { id: RUN });
  check('the Boucle starts as a no-agent workspace command', started.ok === true, started);
  const planTurn = await waitFor(() => { if (read(RC(RUN))) throw new Error(tail()); return turnOf((t) => t.text?.includes('You write the PLAN')); }, 180_000, 'the plan agent');
  const planWs = planTurn.wsId;
  check('the plan agent is told both repositories with their branches', /- acme\/app \(stack risk\), branch develop → \S+/.test(planTurn.text) && /- acme\/design \(stack design-system\), branch main → \S+/.test(planTurn.text), planTurn.text);
  check('the plan agent is told to name a repository per ticket', /Every ticket states `repo`/.test(planTurn.text) && /"required":\["id","title","spec","specText","dependsOn","repo"\]/.test(planTurn.text), planTurn.text);
  check('the unknown repository was cloned and registered, the known one reused', storeNow().repos.some((r) => r.path === path.join(OHOME, 'repos', 'acme', 'app')) && !fs.existsSync(path.join(OHOME, 'repos', 'acme', 'design')), storeNow().repos);

  const ticket = (id, repo, extra = {}) => ({ id, title: `ticket ${id}`, spec: `spec/${id}.md`, specText: `Implement ticket ${id} in its repository, completely.`, dependsOn: [], ...(repo ? { repo } : {}), ...extra });
  const planOf = (tickets, more = {}) => JSON.stringify({ version: 1, tickets, interfaces: {}, ...more });
  const submit = (text) => orch(['fanout', 'plan', 'submit', '-', '--run', RUN], { ws: planWs, cwd: wsOf(planWs).worktreePath, input: text });
  const p1 = await submit(planOf([ticket('NMC-1'), ticket('NMC-2', 'design-system')]));
  check('plan refused: a ticket with no repository', p1.code === 2 && /NMC-1 names no repository/.test(p1.out), p1.out);
  const p2 = await submit(planOf([ticket('NMC-1', 'risk'), ticket('NMC-2', 'design-system')], { interfaces: { 'NMC-1': [{ name: 'button', kind: 'field', shape: 'number', where: { path: 'src/button.ts', new: false } }] } }));
  check('plan refused: a path that only the OTHER repository holds', p2.code === 2 && /"src\/button.ts" is not in the base tree/.test(p2.out), p2.out);
  const p3 = await submit(planOf([ticket('NMC-1', 'risk'), ticket('NMC-2', 'design-system', { dependsOn: ['NMC-1'] })], { interfaces: { 'NMC-1': [{ name: 'app', kind: 'field', shape: 'number', where: { path: 'src/app.ts', new: false } }] }, noSharedBehaviour: ['NMC-1-NMC-2'] }));
  check('plan refused: a dependency between two repositories', p3.code === 2 && /a dependency between two repositories is not supported/.test(p3.out), p3.out);
  check('no implementer before an accepted plan', !turnOf((t) => /impl-/.test(wsOf(t.wsId)?.branch ?? '')), jsonl(TURNS).map((t) => t.wsId));
  const p4 = await submit(planOf([ticket('NMC-1', 'risk'), ticket('NMC-2', 'acme/design')], { interfaces: { 'NMC-1': [{ name: 'app', kind: 'field', shape: 'number', where: { path: 'src/app.ts', new: false } }] } }));
  check('plan accepted (a stack name and owner/name)', p4.code === 0 && /plan accepted/.test(p4.out), p4.out);

  // ── the implementers: each in ITS repository, from ITS branch ──
  const impl = await waitFor(() => { if (read(RC(RUN))) throw new Error(tail()); const s = state(); const a = s?.tickets['NMC-1']?.implementer, b = s?.tickets['NMC-2']?.implementer; return a && b && { 'NMC-1': wsOf(a), 'NMC-2': wsOf(b) }; }, 180_000, 'both implementers');
  check('state: each ticket holds its repository', state().tickets['NMC-1'].repo === 'acme/app' && state().tickets['NMC-2'].repo === 'acme/design', state().tickets);
  check('NMC-1 implementer: a worktree of acme/app, cut from develop', impl['NMC-1'].repoPath === path.join(OHOME, 'repos', 'acme', 'app') && impl['NMC-1'].baseBranch === 'develop' && git(impl['NMC-1'].worktreePath, 'rev-parse', 'HEAD') === START.develop, impl['NMC-1']);
  check('NMC-2 implementer: a worktree of acme/design (the hand clone), cut from main', impl['NMC-2'].repoPath === handDesign && impl['NMC-2'].baseBranch === 'main' && git(impl['NMC-2'].worktreePath, 'rev-parse', 'HEAD') === START.design, impl['NMC-2']);
  const briefOf = (id) => turnOf((t) => t.wsId === id)?.text ?? '';
  check('each implementer brief names its own repository and branch', briefOf(impl['NMC-1'].id).includes('Branch base: origin/develop of acme/app.') && briefOf(impl['NMC-2'].id).includes('Branch base: origin/main of acme/design.'), briefOf(impl['NMC-1'].id));
  for (const [id, file] of [['NMC-1', 'src/feature-app.ts'], ['NMC-2', 'src/feature-design.ts']]) {
    const w = impl[id];
    fs.mkdirSync(path.dirname(path.join(w.worktreePath, file)), { recursive: true });
    fs.writeFileSync(path.join(w.worktreePath, file), `export const x = '${id}';\n`);
    git(w.worktreePath, 'add', '.'); git(w.worktreePath, 'commit', '-q', '-m', `${id}: feature`); git(w.worktreePath, 'push', '-q', 'origin', `HEAD:refs/heads/${w.branch}`);
    const n = await orch(['fanout', 'nominate', id, '--run', RUN], { ws: w.id, cwd: w.worktreePath });
    check(`${id} nominated by its implementer`, n.code === 0, n.out);
  }

  // ── pull requests and reviewers ──
  const rv = await waitFor(() => { if (read(RC(RUN))) throw new Error(tail()); const s = state(); const a = s?.tickets['NMC-1']?.review?.reviewer?.id, b = s?.tickets['NMC-2']?.review?.reviewer?.id; return a && b && s.tickets['NMC-1'].pr && s.tickets['NMC-2'].pr && { 'NMC-1': a, 'NMC-2': b }; }, 240_000, 'both pull requests and reviewers');
  const prs = (slug) => [...forges[slug].prs.values()];
  check('two pull requests, BOTH #1, each into its repository and branch', state().tickets['NMC-1'].pr === 1 && state().tickets['NMC-2'].pr === 1 && prs('acme/app').length === 1 && prs('acme/app')[0].base === 'develop' && prs('acme/design').length === 1 && prs('acme/design')[0].base === 'main' && prs('acme/meta').length === 0, { app: prs('acme/app'), design: prs('acme/design'), meta: prs('acme/meta') });
  for (const id of ['NMC-1', 'NMC-2']) check(`${id} reviewer: a worktree of the ticket's repository`, real(repoDirOf(wsOf(rv[id]).worktreePath)) === real(impl[id].repoPath), { reviewer: wsOf(rv[id]), impl: impl[id].repoPath });

  // ── the loop is killed and started again: same pull requests, same members, no --repos needed to know them ──
  const rec = () => JSON.parse(read(path.join(OHOME, 'noagent', `${RUN}.json`)));
  const before = { pid: rec().pid, members: storeNow().workspaces.length };
  process.kill(-before.pid, 'SIGKILL');
  await sleep(500);
  fs.writeFileSync(FLAGS(RUN), '--tickets NMC-1,NMC-2 --repos risk');
  const narrowed = await orch(['agent', 'restart', RUN]);
  await waitFor(() => read(RC(RUN)).trim(), 120_000, 'the narrowed restart to exit');
  check('a restart naming another set of repositories is refused', narrowed.code === 0 && read(RC(RUN)).trim() === '2' && /\[run-repos\] run ws-loop already spans/.test(read(LOG(RUN))), `${narrowed.out} rc=${read(RC(RUN))} ${read(LOG(RUN)).slice(-500)}`);
  fs.writeFileSync(RC(RUN), '');
  fs.writeFileSync(FLAGS(RUN), '--tickets NMC-1,NMC-2'); // no --repos: the run keeps its repositories
  const passes = () => (read(LOG(RUN)).match(/pass 1 start/g) ?? []).length;
  const seen = passes();
  const again = await orch(['agent', 'restart', RUN]);
  check('the loop restarts without --repos', again.code === 0, again.out);
  await waitFor(() => passes() > seen, 90_000, 'the restarted loop to take a pass');
  check('the restarted loop leads the same run (passes again, not refused)', read(RC(RUN)).trim() === '', read(LOG(RUN)).slice(-600));

  // ── the reviews, the merges, the end ──
  for (const id of ['NMC-1', 'NMC-2']) {
    const w = wsOf(rv[id]);
    const head = state().tickets[id].head;
    const r = await orch(['fanout', 'record', id, '--head', head, '--verdict', 'approve', '--json', '-', '--run', RUN], { ws: w.id, cwd: w.worktreePath, input: '{"findings":{},"fixed":[]}' });
    check(`${id} approve recorded by its reviewer`, r.code === 0, r.out);
  }
  const rc = await waitFor(() => read(RC(RUN)).trim(), 480_000, 'the Boucle to end').catch((e) => { throw new Error(`${e.message}\n${tail()}`); });
  check('the Boucle ends 0: every ticket merged', rc.split('\n').at(-1) === '0', `${rc}\n${tail()}\n${loopSide().slice(0, 600)}`);
  const onBranch = (slug, branch, file) => { try { git(remote(slug), 'cat-file', '-e', `refs/heads/${branch}:${file}`); return true; } catch { return false; } };
  const parents = (slug, branch) => git(remote(slug), 'rev-list', '--parents', '-n', '1', `refs/heads/${branch}`).split(' ').length - 1;
  check('NMC-1 merged into acme/app develop by a merge commit', onBranch('acme/app', 'develop', 'src/feature-app.ts') && parents('acme/app', 'develop') === 2, git(remote('acme/app'), 'log', '--oneline', 'develop'));
  check('NMC-2 merged into acme/design main by a merge commit', onBranch('acme/design', 'main', 'src/feature-design.ts') && parents('acme/design', 'main') === 2, git(remote('acme/design'), 'log', '--oneline', 'main'));
  check('nothing crossed: app has no design change, design no app change, app main untouched', !onBranch('acme/app', 'develop', 'src/feature-design.ts') && !onBranch('acme/design', 'main', 'src/feature-app.ts') && tip('acme/app', 'main') === START.appMain);
  check('after the restart: still one pull request per repository and no second member', prs('acme/app').length === 1 && prs('acme/design').length === 1 && storeNow().workspaces.length === before.members, { before: before.members, now: storeNow().workspaces.length });
  check('every gh pull-request call named its repository', ghLog.filter((c) => c.argv[0] === 'pr').every((c) => c.argv.includes('--repo') || c.argv.includes('-R')), ghLog.filter((c) => c.argv[0] === 'pr' && !c.argv.includes('--repo')).slice(0, 3));

  // ── what the human reads ──
  const report = JSON.parse(read(OUT(RUN)).trim().split('\n').at(-1)).report;
  check('the report names each ticket\'s repository and pull request', report.repos?.['NMC-1']?.repo === 'acme/app' && report.repos?.['NMC-2']?.repo === 'acme/design' && report.repos['NMC-1'].pr === 1 && report.repos['NMC-2'].pr === 1, report);
  check('the closing summary names them', /NMC-1 acme\/app#1/.test(read(LOG(RUN))) && /NMC-2 acme\/design#1/.test(read(LOG(RUN))), read(LOG(RUN)).split('\n').slice(-3).join('\n'));
  const audit = await orch(['fanout', 'audit', RUN]);
  check('fanout audit names each repository and pull request', audit.code === 0 && /TICKET NMC-1[^\n]* · acme\/app/.test(audit.stdout) && /TICKET NMC-2[^\n]* · acme\/design/.test(audit.stdout) && /MERGE pr acme\/app#1/.test(audit.stdout) && /MERGE pr acme\/design#1/.test(audit.stdout), audit.stdout);
} catch (e) {
  check('the rig ran to its end', false, String(e?.stack ?? e));
} finally {
  cleanup();
  ghServer.close();
}
console.log(`FANOUT MULTI-REPO: ${failed.length ? `RED ${failed.join(' | ')}` : 'ALL PASS'} (${checks} checks)`);
process.exit(failed.length ? 1 : 0);
