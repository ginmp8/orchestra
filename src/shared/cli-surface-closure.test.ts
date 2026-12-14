// #903 (CLI 9/10, spec #890) — the surface is CLOSED: no PENDING list anywhere, and completeness is strict both ways against the host (HOST_API_METHODS / HOST_PUSH_SUBSCRIPTIONS).
// Criterion 1. The registry half reads `CLI_REGISTRY` of #904 through its owners' spreads (#896–#902); it fails — never skips — when the registry is absent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST_API_METHODS, HOST_PUSH_SUBSCRIPTIONS } from './host-api-split.ts';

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

/** What an entry names on the host: a request/response method, or a push subscription. */
const methodOf = (e: any): string | undefined => e.method;
const subscriptionOf = (e: any): string | undefined => e.subscription ?? e.channel;

test('criterion 1 — completeness is strict both ways: every host method / push subscription has a registry entry, and every entry names one', async () => {
  const mod: any = await import('./cli-registry.ts');
  const registry: any[] = mod.CLI_REGISTRY;
  assert.ok(Array.isArray(registry) && registry.length > 0, 'CLI_REGISTRY is missing or empty');
  const methods = new Set(registry.map(methodOf).filter(Boolean) as string[]);
  const subs = new Set(registry.map(subscriptionOf).filter(Boolean) as string[]);
  const uncoveredMethods = HOST_API_METHODS.filter((m) => !methods.has(m));
  const uncoveredSubs = HOST_PUSH_SUBSCRIPTIONS.filter((s) => !subs.has(s));
  assert.deepEqual(uncoveredMethods, [], `host methods with no CLI entry: ${uncoveredMethods.join(', ')}`);
  assert.deepEqual(uncoveredSubs, [], `host push subscriptions with no CLI entry: ${uncoveredSubs.join(', ')}`);
  const hostM = new Set(HOST_API_METHODS);
  const hostS = new Set(HOST_PUSH_SUBSCRIPTIONS);
  const nameless = registry.filter((e) => !methodOf(e) && !subscriptionOf(e));
  assert.deepEqual(nameless.map((e) => `${e.noun} ${e.verb}`), [], 'registry entries naming neither a host method nor a push subscription');
  const ghosts = registry.filter((e) => (methodOf(e) && !hostM.has(methodOf(e)!)) || (subscriptionOf(e) && !hostS.has(subscriptionOf(e)!)));
  assert.deepEqual(ghosts.map((e) => `${e.noun} ${e.verb}`), [], 'registry entries naming no host method / subscription');
});
