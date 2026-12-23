import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { awaitingRecheck, cleanupDelayError, DAY_MS, formatCleanupReport, HOST_HOOK_SCRIPTS, HOST_SKILLS, isHostGeneratedPath, normalizeCleanupDelayDays } from './workspace-cleanup.ts';

const ROOT = path.join(import.meta.dirname, '..', '..');
const WORKSPACES = fs.readFileSync(path.join(ROOT, 'src/main/workspaces.ts'), 'utf8');

test('delay: default 7, 0 = off, anything but a whole day count is refused', () => {
  assert.equal(normalizeCleanupDelayDays(undefined), 7);
  assert.equal(normalizeCleanupDelayDays(0), 0);
  assert.equal(normalizeCleanupDelayDays(2.5), 7);
  assert.ok(cleanupDelayError(-1) && cleanupDelayError('7') && !cleanupDelayError(30));
});

test('a kept workspace waits a day; a block older than the current archive is stale', () => {
  const now = 100 * DAY_MS;
  assert.equal(awaitingRecheck(now - 3_600_000, now - 9 * DAY_MS, now), true);
  assert.equal(awaitingRecheck(now - DAY_MS, now - 9 * DAY_MS, now), false);
  assert.equal(awaitingRecheck(now - 3_600_000, now - 60_000, now), false);
  assert.equal(awaitingRecheck(undefined, 0, now), false);
});

test('every hook script and skill installOrchestraHooks writes is a host-generated path', () => {
  const scripts = [...WORKSPACES.matchAll(/w\('([a-z-]+\.sh)'/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 15, String(scripts.length));
  for (const s of scripts) assert.ok(HOST_HOOK_SCRIPTS.includes(s), `${s} is written by the host and missing from HOST_HOOK_SCRIPTS`);
  const skills = /const all: Array<\[string, string\]> = \[(.*?)\];/.exec(WORKSPACES)![1];
  for (const m of skills.matchAll(/\['(orchestra-[a-z-]+)'/g)) assert.ok(HOST_SKILLS.includes(m[1]), m[1]);
});

test('host paths are exact: a file of the repository beside them is work', () => {
  for (const p of ['.claude/settings.local.json', '.orchestra/role', '.orchestra/orchestra-hook.sh', '.orchestra/roles/reviewer.md', '.claude/skills/orchestra-status/SKILL.md']) assert.ok(isHostGeneratedPath(p, false), p);
  for (const p of ['.orchestra/pre-nomination-checks.json', '.claude/settings.json', '.claude/skills/orchestra-status/notes.md', '.claude/skills/ship/SKILL.md', 'src/.orchestra/role']) assert.equal(isHostGeneratedPath(p, false), false, p);
  assert.equal(isHostGeneratedPath('.claude/skills/verified-fanout/SKILL.md', false), false, "a repo's own skill");
  assert.equal(isHostGeneratedPath('.claude/skills/verified-fanout/references/a.md', true), true);
});

test('report: what would be deleted, what is kept and why; says when deletion is off', () => {
  const text = formatCleanupReport([
    { id: 'aaaaaaaa-1', name: 'n', branch: 'b', archivedDays: 9, verdict: 'delete', reasons: [] },
    { id: 'bbbbbbbb-2', name: 'b', branch: 'b', archivedDays: null, verdict: 'keep', reasons: ['stash in x'] },
  ], 0);
  assert.match(text, /Automatic deletion is OFF/);
  assert.match(text, /would delete 1, keep 1/);
  assert.match(text, /^DELETE {2}aaaaaaaa {2}n \(b\) {2}archived 9d$/m);
  assert.match(text, /^KEEP {4}bbbbbbbb {2}b {2}archived \? — stash in x$/m);
});

test('the host starts and stops the sweep', () => {
  const host = fs.readFileSync(path.join(ROOT, 'src/main/host-services.ts'), 'utf8');
  assert.match(host, /^ {2}startWorkspaceCleanup\(\);$/m);
  assert.match(host, /^ {2}stopWorkspaceCleanup\(\);$/m);
});
