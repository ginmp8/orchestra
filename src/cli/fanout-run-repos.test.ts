// `fanout run --repos`: the stacks of a metarepo and owner/name, the state of a run over several repositories, and what a single-repository run keeps unchanged.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { resolveRunRepos, sameRepos } from './fanout-run-repos.ts';
import { realExec } from './fanout-run-live.ts';
import type { Exec } from '../shared/fanout-loop-live-git.ts';
import { newState, parseState } from '../shared/fanout-state.ts';
import { PER_TICKET_REPO, PER_TICKET_TARGET, isRepoSlug, portsOf, repoKeyOf, targetOfTicket, ticketView } from '../shared/fanout-repos.ts';
import { renderPlanBrief } from '../shared/fanout-plan-brief.ts';

const made: string[] = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });
const STACKS = '[stack "risk"]\n\tpath = risk\n\turl = git@github.com:mobile-club/verdict.git\n\tbranch = develop\n[stack "design-system"]\n\tpath = design-system\n\turl = https://github.com/mobile-club/design-system.git\n\tbranch = main\n[stack "gitlab"]\n\tpath = g\n\turl = git@gitlab.com:x/y.git\n\tbranch = main\n';
function meta(stacks: string | null): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fanout-repos-'));
  made.push(d);
  execFileSync('git', ['init', '-q', '-b', 'main', d]);
  if (stacks !== null) fs.writeFileSync(path.join(d, 'stacks.config'), stacks);
  return d;
}
const noGh: Exec = (cmd, args, opts) => (cmd === 'gh' ? Promise.resolve({ code: 1, stdout: '', stderr: 'no network' }) : realExec(cmd, args, opts));
const gh = (branch: string): Exec => (cmd, args, opts) => (cmd === 'gh' ? Promise.resolve({ code: 0, stdout: `${branch}\n`, stderr: '' }) : realExec(cmd, args, opts));
const refused = (want: RegExp) => (e: Error) => /^\[run-repos\]/.test(e.message) && want.test(e.message);

test('a stack gives its repository and branch (scp or https url); @branch overrides; a stack named from a subdirectory is found', async () => {
  const d = meta(STACKS);
  const want = { 'mobile-club/verdict': { target: 'develop', name: 'risk' }, 'mobile-club/design-system': { target: 'main', name: 'design-system' } };
  assert.deepEqual(await resolveRunRepos(noGh, d, 'risk, design-system'), want);
  fs.mkdirSync(path.join(d, 'sub'));
  assert.deepEqual(await resolveRunRepos(noGh, path.join(d, 'sub'), 'risk@main'), { 'mobile-club/verdict': { target: 'main', name: 'risk' } });
});

test('owner/name takes the forge\'s default branch, never a guess; @branch needs no forge', async () => {
  const d = meta(null);
  assert.deepEqual(await resolveRunRepos(gh('trunk'), d, 'o/api,o/ui@release/1'), { 'o/api': { target: 'trunk' }, 'o/ui': { target: 'release/1' } });
  await assert.rejects(resolveRunRepos(noGh, d, 'o/api'), refused(/cannot read the default branch of o\/api[^]*o\/api@<branch>/));
});

test('the url of the clone\'s own git config wins over stacks.config (the factory setup writes it there)', async () => {
  const d = meta(STACKS);
  execFileSync('git', ['-C', d, 'config', 'stack.risk.url', 'https://github.com/fork/verdict.git']);
  assert.deepEqual(Object.keys(await resolveRunRepos(noGh, d, 'risk')), ['fork/verdict']);
});

test('refused: unknown stack (the known ones named), no stacks.config, not GitHub, a path walk, one repository with two branches, an empty list', async () => {
  const d = meta(STACKS);
  await assert.rejects(resolveRunRepos(noGh, d, 'risk,nope'), refused(/unknown stack "nope"[^]*risk, design-system, gitlab/));
  await assert.rejects(resolveRunRepos(noGh, meta(null), 'risk'), refused(/no stacks\.config/));
  await assert.rejects(resolveRunRepos(noGh, d, 'gitlab'), refused(/not a GitHub repository/));
  for (const bad of ['../etc@main', 'a/..@main', 'o/r@-x', 'o/r@a@b']) await assert.rejects(resolveRunRepos(noGh, d, bad), refused(/./), bad);
  await assert.rejects(resolveRunRepos(noGh, d, 'risk,mobile-club/verdict@main'), refused(/named twice with two branches/));
  await assert.rejects(resolveRunRepos(noGh, d, ' , '), refused(/at least one/));
  assert.deepEqual(Object.keys(await resolveRunRepos(noGh, d, 'risk,mobile-club/Verdict@develop')), ['mobile-club/verdict'], 'the same repository twice with one branch is one');
});

test('sameRepos ignores order, case and short names, not a branch', () => {
  const a = { 'o/api': { target: 'develop', name: 'api' }, 'o/ui': { target: 'main', path: '/x' } };
  assert.equal(sameRepos(a, { 'o/ui': { target: 'main' }, 'O/API': { target: 'develop' } }), true);
  assert.equal(sameRepos(a, { 'o/api': { target: 'main' }, 'o/ui': { target: 'main' } }), false);
  assert.equal(sameRepos(a, { 'o/api': { target: 'develop' } }), false);
});

const NOW = '2026-12-28T00:00:00.000Z';
test('the state of a run over several repositories: no repository nor target of its own; each ticket reads its own; a round trip keeps it', () => {
  const s = newState('r1', { repos: { 'o/api': { target: 'develop' }, 'o/ui': { target: 'main', path: '/x' } }, now: NOW });
  assert.deepEqual([s.repo, s.target], [PER_TICKET_REPO, PER_TICKET_TARGET]);
  const t = { ...newState('r2', { target: 'main', now: NOW }), ...s, tickets: { A: { ...({} as never), repo: 'o/ui' }, B: {} as never } };
  assert.equal(targetOfTicket(t, 'A'), 'main');
  assert.equal(targetOfTicket(t, 'B'), PER_TICKET_TARGET, 'a ticket with no repository has no real target');
  assert.deepEqual([ticketView(t, 'A').repo, ticketView(t, 'A').target], ['o/ui', 'main']);
  assert.equal(repoKeyOf({ 'o/api': { target: 'd', name: 'risk' } }, 'Risk'), 'o/api');
  assert.equal(repoKeyOf(s.repos!, 'o/other'), null);
  const round = parseState(JSON.parse(JSON.stringify(s)));
  assert.deepEqual(round.repos, s.repos);
});

test('a state naming a ticket repository outside the run\'s table (or in a single-repository run) is refused at load', () => {
  const ticket = { branch: null, pr: null, head: null, verdict: 'none', dependsOn: [], builtOn: {}, frozenInterface: null, mergedAccepted: null, status: 'todo', updatedAt: NOW };
  const s = newState('r1', { repos: { 'o/api': { target: 'develop' } }, now: NOW });
  assert.throws(() => parseState({ ...s, tickets: { A: { ...ticket, repo: 'o/elsewhere' } } }), /not one of the run's repositories/);
  assert.throws(() => parseState({ ...newState('r1', { target: 'main', now: NOW }), tickets: { A: { ...ticket, repo: 'o/api' } } }), /not one of the run's repositories/);
  assert.equal(parseState({ ...s, tickets: { A: { ...ticket, repo: 'o/api' } } }).tickets.A.repo, 'o/api');
  assert.throws(() => parseState({ ...s, repos: { 'o/api': { target: 'a b' } } }), /target must be a branch name/);
});

test('portsOf: a single-repository run keeps its ports; several never fall back to them', () => {
  const deps = { forge: 'F', git: 'G', repoPorts: (r: string) => ({ forge: `F:${r}`, git: `G:${r}` }) };
  const one = newState('r1', { target: 'main', now: NOW });
  assert.deepEqual(portsOf(deps, one, 'A'), { forge: 'F', git: 'G' });
  const many = { ...newState('r1', { repos: { 'o/api': { target: 'develop' } }, now: NOW }), tickets: { A: { repo: 'o/api' } as never, B: {} as never } };
  assert.deepEqual(portsOf(deps, many, 'A'), { forge: 'F:o/api', git: 'G:o/api' });
  assert.throws(() => portsOf(deps, many, 'B'), /no repository recorded/);
  assert.throws(() => portsOf({ forge: 'F', git: 'G' }, many, 'A'), /no ports for the repository/);
  assert.equal(isRepoSlug('a/b'), true);
  assert.equal(isRepoSlug('a/..'), false);
});

test('a single-repository plan brief is unchanged: no `repo` in the schema, no rule 7', () => {
  const one = renderPlanBrief(['A', 'B'], { run: 'r1' });
  assert.doesNotMatch(one, /"repo":\{/);
  assert.doesNotMatch(one, /SEVERAL REPOSITORIES/);
  const many = renderPlanBrief(['A'], { run: 'r1', multiRepo: true, checkouts: [{ repo: 'o/api', path: '/c', name: 'api', target: 'develop' }] });
  assert.match(many, /- o\/api \(stack api\), branch develop → \/c/);
  assert.match(many, /"required":\["id","title","spec","specText","dependsOn","repo"\]/);
  assert.match(many, /7\. THIS RUN SPANS SEVERAL REPOSITORIES/);
});
