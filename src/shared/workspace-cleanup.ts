// #352 (spec #349) — pure half of the delayed delete of an archived, agent-spawned workspace: the delay setting,
// who is due, which paths the host generates (never "work"), and the dry-run text. Git: src/main/workspace-loss.ts.
import { BROWSER_SKILL_NAME } from './browser-skill.ts';
import { FANOUT_RUN_SKILL_NAME } from './fanout-run-skill.ts';
import { FANOUT_ROLE_FILES } from './fanout-role-files.ts';
import { ROLE_SENTINEL_FILE, TICKET_BRANCH_FILE } from './role-guard.ts';
import { COORDINATOR_SENTINEL_FILE } from './run-position.ts';
import { SUBAGENT_MODEL_FILE } from './subagent-model-guard.ts';
import { VERIFIED_FANOUT_SKILL_NAME } from './verified-fanout-skill.ts';

export const DEFAULT_CLEANUP_DELAY_DAYS = 7;
export const CLEANUP_DELAY_MAX_DAYS = 3650;
export const DAY_MS = 86_400_000;
/** A kept workspace is checked again the next day. */
export const CLEANUP_RECHECK_MS = DAY_MS;

/** Why `v` is not a delay, or null. 0 = off. */
export function cleanupDelayError(v: unknown): string | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= CLEANUP_DELAY_MAX_DAYS
    ? null
    : `the delay is a whole number of days, 0 (off) to ${CLEANUP_DELAY_MAX_DAYS}`;
}

/** The stored value, or the default when absent / unreadable. */
export function normalizeCleanupDelayDays(v: unknown): number {
  return cleanupDelayError(v) === null ? (v as number) : DEFAULT_CLEANUP_DELAY_DAYS;
}

/** Is a workspace kept at `blocked.at` still waiting for its next check? A block older than the current archive is stale. */
export function awaitingRecheck(blockedAt: number | undefined, archivedAt: number, now: number): boolean {
  return blockedAt !== undefined && blockedAt >= archivedAt && now - blockedAt < CLEANUP_RECHECK_MS;
}

// Every script `installOrchestraHooks` writes (pinned to it by workspace-cleanup.test.ts).
export const HOST_HOOK_SCRIPTS: readonly string[] = [
  'rename-instruction.sh', 'orchestra-hook.sh', 'comms-resurface.sh', 'inbox-instruction.sh', 'orchestrator-instruction.sh',
  'orchestrator-guard.sh', 'home-root-guard.sh', 'role-guard.sh', 'tmp-guard.sh', 'subagent-model-guard.sh',
  'self-modify-instruction.sh', 'bus-switches-instruction.sh', 'bloc-html-instruction.sh', 'slack-fil-lie-instruction.sh',
  'fieldguide-instruction.sh',
  // written by earlier builds, still on disk in an old worktree
  'spawn-instruction.sh', 'comms-instruction.sh', 'repo-routes-instruction.sh', 'spawn-resurface.sh', 'link-instruction.sh',
];

export const HOST_SKILLS: readonly string[] = [
  'orchestra-spawn', 'orchestra-comms', 'orchestra-workspace-admin', 'orchestra-rename', 'orchestra-status', BROWSER_SKILL_NAME, FANOUT_RUN_SKILL_NAME,
  // retired, still on disk in an old worktree
  'orchestra-repos', 'orchestra-promote', 'orchestra-attach', 'orchestra-set-repo', 'orchestra-migrate-account', 'orchestra-link',
];

const HOST_FILES: ReadonlySet<string> = new Set([
  ...['.gitignore', '.hooks-version', '.branch-renamed', '.link-nudges', 'bus-switches', COORDINATOR_SENTINEL_FILE, ROLE_SENTINEL_FILE, TICKET_BRANCH_FILE, SUBAGENT_MODEL_FILE, ...HOST_HOOK_SCRIPTS].map((f) => `.orchestra/${f}`),
  ...FANOUT_ROLE_FILES.map((r) => r.worktreePath),
  '.claude/settings.local.json',
  ...HOST_SKILLS.map((s) => `.claude/skills/${s}/SKILL.md`),
]);

/** A path (relative to the workspace's own worktree) the host writes itself. `ownsVerifiedFanout`: the verified-fanout
 *  skill there is Orchestra's generated copy — a repo's own skill of that name is work like any other file. */
export function isHostGeneratedPath(rel: string, ownsVerifiedFanout: boolean): boolean {
  return HOST_FILES.has(rel) || (ownsVerifiedFanout && rel.startsWith(`.claude/skills/${VERIFIED_FANOUT_SKILL_NAME}/`));
}

export interface CleanupRow {
  id: string;
  name: string;
  branch: string;
  /** Whole days since the archive; null when the record carries no archive date. */
  archivedDays: number | null;
  verdict: 'delete' | 'deleted' | 'keep';
  reasons: string[];
}

/** The dry-run text: what would be deleted, what is kept and why. */
export function formatCleanupReport(rows: readonly CleanupRow[], delayDays: number): string {
  const del = rows.filter((r) => r.verdict === 'delete').length;
  const head = [
    delayDays === 0
      ? `workspace cleanup — dry run, nothing was changed. Automatic deletion is OFF (delay 0); this preview assumes ${DEFAULT_CLEANUP_DELAY_DAYS} days.`
      : `workspace cleanup — dry run, nothing was changed (delay ${delayDays} days)`,
    `would delete ${del}, keep ${rows.length - del}`,
  ];
  const line = (r: CleanupRow): string =>
    `${r.verdict === 'delete' ? 'DELETE' : 'KEEP  '}  ${r.id.slice(0, 8)}  ${r.name === r.branch ? r.branch : `${r.name} (${r.branch})`}  archived ${r.archivedDays === null ? '?' : `${r.archivedDays}d`}${r.reasons.length ? ` — ${r.reasons.join('; ')}` : ''}`;
  return [...head, ...rows.map(line)].join('\n');
}
