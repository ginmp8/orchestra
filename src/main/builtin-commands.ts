// The CLI's built-in slash commands, remembered per account config dir so the `/` menu lists them BEFORE a session's first message
// (`session/init`, their only source, arrives with the first request).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BUILTIN_DESC, builtinCommandsOf } from '../shared/slash-menu.ts';
import type { AgentSkillInfo } from '../shared/types.ts';

const file = (): string => path.join(process.env.ORCHESTRA_HOME || path.join(os.homedir(), '.orchestra'), 'builtin-commands.json');

type Remembered = Record<string, string[]>;
let cache: { file: string; byDir: Remembered } | null = null;

function load(): Remembered {
  const f = file();
  if (cache?.file === f) return cache.byDir;
  const byDir: Remembered = {};
  try {
    const raw = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
    for (const [dir, names] of Object.entries(raw ?? {})) {
      if (Array.isArray(names)) byDir[dir] = names.filter((n): n is string => typeof n === 'string');
    }
  } catch {
    // absent or unreadable: relearnt at the next session/init
  }
  cache = { file: f, byDir };
  return byDir;
}

/** Custom command names (`commands/*.md`) of a `.claude`-shaped dir: they belong to one repo / account, never to the CLI. */
function customCommands(dir: string): string[] {
  try {
    return fs.readdirSync(path.join(dir, 'commands')).filter((n) => n.endsWith('.md')).map((n) => n.slice(0, -3));
  } catch {
    return [];
  }
}

/** Keep what a live session reported, minus the repo's / user's own skills and commands. Writes only on a change. */
export function rememberBuiltinCommands(configDir: string, projectDir: string | undefined, slashCommands: readonly string[], skills: readonly AgentSkillInfo[]): void {
  const own = [...skills.map((s) => s.name), ...customCommands(configDir), ...(projectDir ? customCommands(path.join(projectDir, '.claude')) : [])];
  const names = builtinCommandsOf(slashCommands, own);
  const byDir = load();
  if (!names.length || JSON.stringify(byDir[configDir]) === JSON.stringify(names)) return;
  byDir[configDir] = names;
  const f = file();
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(byDir));
  fs.renameSync(tmp, f);
}

/** The built-ins last seen under `configDir`; an account that never ran a session borrows another's (same CLI). */
export function rememberedBuiltinCommands(configDir: string): AgentSkillInfo[] {
  const byDir = load();
  const names = byDir[configDir] ?? Object.values(byDir)[0] ?? [];
  return names.map((name) => ({ name, description: BUILTIN_DESC[name] ?? '', source: 'builtin' }));
}
