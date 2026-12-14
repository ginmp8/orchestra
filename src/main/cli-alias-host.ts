// #902: the host's per-old-name counter. Every call through an old CLI verb name (CLI_ALIASES) moves its counter by one; `orchestra bus-status`
// prints it. Persisted (`<ORCHESTRA_HOME>/cli-alias-calls.json`) because the removal gate is « zero for 14 days » — a restart must not reset it.
import fs from 'node:fs';
import path from 'node:path';
import { isOldVerb, type AliasCallView } from '../shared/cli-aliases.ts';
import { orchestraHome } from './platform/index.ts';

type Table = Record<string, { count: number; lastAt: number }>;

const file = (): string => path.join(orchestraHome(), 'cli-alias-calls.json');

function load(): Table {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object') return {};
    const out: Table = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const e = v as { count?: unknown; lastAt?: unknown } | null;
      if (isOldVerb(k) && e && typeof e.count === 'number' && typeof e.lastAt === 'number') out[k] = { count: e.count, lastAt: e.lastAt };
    }
    return out;
  } catch {
    return {}; // absent / unreadable = nothing counted yet
  }
}

/** Count one call through the old verb `oldName`. A name that is no alias is ignored (the route is open to any local caller; it must not grow the file). */
export function recordAliasCall(oldName: string, now: number = Date.now()): void {
  if (!isOldVerb(oldName)) return;
  const t = load();
  t[oldName] = { count: (t[oldName]?.count ?? 0) + 1, lastAt: now };
  try {
    const f = file();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(`${f}.tmp`, JSON.stringify(t));
    fs.renameSync(`${f}.tmp`, f);
  } catch {
    /* a counter write never breaks the verb it counts */
  }
}

/** What `/busStatus` returns for the CLI's `old verb names:` line. */
export function aliasCallsView(): AliasCallView[] {
  return Object.entries(load()).map(([name, v]) => ({ name, count: v.count, lastAt: v.lastAt }));
}

/** `POST /aliasCall {name}` — the CLI announces an old name just before it runs it. */
export function dispatchAliasCall(msg: Record<string, unknown>): { ok: boolean; error?: string } {
  if (typeof msg.name !== 'string' || !isOldVerb(msg.name)) return { ok: false, error: 'not an old verb name' };
  recordAliasCall(msg.name);
  return { ok: true };
}
