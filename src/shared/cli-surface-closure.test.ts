// #903 (CLI 9/10, spec #890) — the surface is CLOSED: no PENDING list anywhere, and completeness is strict both ways against the host (HOST_API_METHODS / HOST_PUSH_SUBSCRIPTIONS).
// Criterion 1. Reads `CLI_REGISTRY` (cli-registry.ts, #904) with its owners' spreads (#896–#902); red — never skipped — while any host member is unregistered.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FRONTEND_ONLY_COMMANDS, HOST_API_METHODS, HOST_PUSH_SUBSCRIPTIONS } from './host-api-split.ts';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const sources = () => walk(SRC).filter((f) => /\.(ts|tsx)$/.test(f));

// #904's PENDING list: an identifier `PENDING_METHODS` / `PENDING_SUBSCRIPTIONS`, or an exported `*pending*` const in a cli-registry file / this test's family.
const PENDING_ID = /\bPENDING_(METHODS|SUBSCRIPTIONS|HOST_[A-Z_]+|REGISTRY)\b/;
const PENDING_EXPORT = /export const \w*[Pp]ending\w*\s*[:=]/; // only inside the CLI's own files (`pendingWords` of the vague UI is unrelated)

test('criterion 1 — no PENDING list exists in the code (the list #904 carried is deleted, not emptied)', () => {
  const hits = sources()
    .filter((f) => !/\.test\.tsx?$/.test(f))
    .filter((f) => { const t = fs.readFileSync(f, 'utf8'); return PENDING_ID.test(t) || (/[\\/]cli-[\w-]+\.ts$/.test(f) && PENDING_EXPORT.test(t)); })
    .map((f) => path.relative(SRC, f));
  assert.deepEqual(hits, [], `a PENDING list is still in the code: ${hits.join(', ')}`);
});

test('criterion 1 — completeness is strict both ways: every host method / push subscription has a registry entry, and every entry names one', async () => {
  const { CLI_REGISTRY } = await import('./cli-registry.ts');
  // an entry's `method` is a HOST_API_METHODS member or an `on*` member of HOST_PUSH_SUBSCRIPTIONS (cli-registry.ts)
  const named = new Set(CLI_REGISTRY.map((e) => e.method));
  const uncovered = [...HOST_API_METHODS, ...HOST_PUSH_SUBSCRIPTIONS].filter((m) => !named.has(m));
  assert.deepEqual(uncovered, [], `host methods / push subscriptions with no CLI entry: ${uncovered.join(', ')}`);
  const host = new Set([...HOST_API_METHODS, ...HOST_PUSH_SUBSCRIPTIONS, ...Object.keys(FRONTEND_ONLY_COMMANDS)]); // #1187: the window's actions
  const ghosts = CLI_REGISTRY.filter((e) => !e.method || !host.has(e.method));
  assert.deepEqual(ghosts.map((e) => `${e.noun} ${e.verb}`), [], 'registry entries naming no host method / subscription / window action');
});
