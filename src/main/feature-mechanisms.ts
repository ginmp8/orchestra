// #1048 — the mécanismes' firings and effects, in the feature store (#1045). A row holds a feature id, a time and an outcome: never a workspace id.
// An effect not yet decided is PENDING while the host that fired it lives; once that host is gone nothing can observe it any more: UNKNOWN.

import fs from 'node:fs';
import path from 'node:path';
import { openFeatureStore } from './feature-store.ts';
import { orchestraHome } from './platform/index.ts';
import { log } from './logger.ts';
import { defaultHostLockDeps, ownRecord, probePid } from './host-lock.ts';
import { installFiringRecorder, mechanismFired, sweepMechanismWatches, type FiringHandle } from './feature-watch.ts';
import { MECHANISMS, type FiringOutcome, type MechanismKind } from '../shared/feature-effects.ts';

export type { FiringHandle };

const DAY_MS = 86_400_000;
export const RETENTION_MS = 365 * DAY_MS;
export const MECHANISM_SWEEP_MS = 5_000;
export const FIGURE_WINDOWS_DAYS = [7, 30, 90] as const;

export interface MechanismFigures {
  firings: number;
  effect: number;
  noEffect: number;
  pending: number;
  unknown: number;
}

type Db = ReturnType<typeof openFeatureStore>;
const stores = new Map<string, Db>();
let failureLogged = false;
const failed = (what: string, e: unknown): void => {
  if (failureLogged) return;
  failureLogged = true;
  log.warn(`feature-mechanisms: ${what} failed (logged once)`, e);
};

function db(home: string): Db {
  let d = stores.get(home);
  if (d) return d;
  d = openFeatureStore(home);
  d.exec(`CREATE TABLE IF NOT EXISTS firings (
    id INTEGER PRIMARY KEY AUTOINCREMENT, feature TEXT NOT NULL, at INTEGER NOT NULL,
    source TEXT NOT NULL DEFAULT 'host', effect TEXT, host TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS firings_feature_at ON firings (feature, at)`);
  d.prepare('DELETE FROM firings WHERE at < ?').run(Date.now() - RETENTION_MS);
  stores.set(home, d);
  return d;
}

/** `<pid>.<start ticks>`: a recycled pid is another host. */
function hostToken(home: string): string {
  const rec = ownRecord(defaultHostLockDeps(home));
  return `${rec.pid}.${rec.startTicks}`;
}

function hostAlive(home: string, token: string): boolean {
  const [pid, ticks] = token.split('.').map(Number);
  const probe = probePid(defaultHostLockDeps(home))(pid);
  return probe.alive && (probe.startTicks === null || probe.startTicks === ticks);
}

const NO_HANDLE: FiringHandle = { settle: () => {} };

/** One firing of `feature`, source host, pending until settled. Never throws. */
export function recordFiring(home: string, feature: string, at: number = Date.now()): FiringHandle {
  try {
    const id = db(home).prepare("INSERT INTO firings (feature, at, source, host) VALUES (?,?,'host',?)").run(feature, at, hostToken(home)).lastInsertRowid;
    return {
      settle: (outcome: FiringOutcome) => {
        try {
          db(home).prepare('UPDATE firings SET effect = ? WHERE id = ? AND effect IS NULL').run(outcome, id);
        } catch (e) {
          failed('settling a firing', e);
        }
      },
    };
  } catch (e) {
    failed('recording a firing', e);
    return NO_HANDLE;
  }
}

/** The firings of `feature` in the last `sinceDays`. Never throws (an unreadable store counts nothing). */
export function mechanismFigures(home: string, feature: string, sinceDays: number, now: number = Date.now()): MechanismFigures {
  const out: MechanismFigures = { firings: 0, effect: 0, noEffect: 0, pending: 0, unknown: 0 };
  try {
    const rows = db(home)
      .prepare('SELECT effect, host, COUNT(*) AS n FROM firings WHERE feature = ? AND at >= ? GROUP BY effect, host')
      .all(feature, now - sinceDays * DAY_MS) as Array<{ effect: FiringOutcome | null; host: string; n: number }>;
    for (const r of rows) {
      out.firings += r.n;
      if (r.effect === 'effect') out.effect += r.n;
      else if (r.effect === 'no-effect') out.noEffect += r.n;
      else if (r.effect === 'unknown' || !hostAlive(home, r.host)) out.unknown += r.n;
      else out.pending += r.n;
    }
  } catch (e) {
    failed('reading the figures', e);
  }
  return out;
}

// ─── The report ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
type Windows = Record<`${(typeof FIGURE_WINDOWS_DAYS)[number]}`, MechanismFigures>;
export type WithFigures<R> = R & { figures?: Windows };

const MECHANISM_FEATURES = new Map<string, boolean>(Object.values(MECHANISMS).map((m) => [m.feature, m.rule === 'none']));

/** Give each mécanisme's report row its 7 / 30 / 90-day figures. */
export function attachMechanismFigures<R extends { id: string }, T extends { features: R[] }>(report: T, home: string, now: number = Date.now()): T & { features: WithFigures<R>[] } {
  const features = report.features.map((f): WithFigures<R> => {
    if (!MECHANISM_FEATURES.has(f.id)) return f;
    const figures = Object.fromEntries(FIGURE_WINDOWS_DAYS.map((d) => [`${d}`, mechanismFigures(home, f.id, d, now)])) as Windows;
    return { ...f, figures };
  });
  return { ...report, features };
}

/** The text report's lines under a mécanisme: firings, effects, then pending and unknown apart. A filet de sécurité shows its firings only. */
export function mechanismLines(row: { id: string; figures?: Windows }): string[] {
  if (!row.figures) return [];
  const safetyNet = MECHANISM_FEATURES.get(row.id) === true;
  return FIGURE_WINDOWS_DAYS.map((d) => {
    const f = row.figures![`${d}`];
    const head = `  ${d}d: ${f.firings} firing(s)`;
    return safetyNet ? head : `${head} · effect ${f.effect} · no effect ${f.noEffect} · pending ${f.pending} · unknown ${f.unknown}`;
  });
}

// ─── The host ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The keepers count their Docker refusals / held calls here (one JSON line each); the host drains it. */
export const keeperFiringsFile = (home: string): string => path.join(home, 'keepers', 'feature-firings.jsonl');

export function drainKeeperFirings(home: string): void {
  const file = keeperFiringsFile(home);
  const taken = `${file}.draining`;
  try {
    if (!fs.existsSync(taken)) {
      if (!fs.existsSync(file)) return;
      fs.renameSync(file, taken);
    }
    for (const line of fs.readFileSync(taken, 'utf8').split('\n')) {
      try {
        const r = JSON.parse(line) as { kind?: unknown };
        if (r.kind === 'dockerLimits' || r.kind === 'admission') mechanismFired(r.kind satisfies MechanismKind);
      } catch {
        /* a blank or torn line */
      }
    }
    fs.rmSync(taken, { force: true });
  } catch (e) {
    failed('draining the keepers firings', e);
  }
}

/** The pending firings of hosts that are gone can no longer be observed. */
function settleOrphans(home: string): void {
  try {
    const hosts = db(home).prepare('SELECT DISTINCT host FROM firings WHERE effect IS NULL').all() as Array<{ host: string }>;
    const own = hostToken(home);
    for (const { host } of hosts) {
      if (host !== own && !hostAlive(home, host)) db(home).prepare("UPDATE firings SET effect = 'unknown' WHERE effect IS NULL AND host = ?").run(host);
    }
  } catch (e) {
    failed('settling the orphaned firings', e);
  }
}

let timer: ReturnType<typeof setInterval> | null = null;

/** Start counting (idempotent) — called once by the host, before any mécanisme starts. */
export function startFeatureMechanisms(opts: { home?: string; now?: () => number; sweepMs?: number } = {}): void {
  if (timer) return;
  const home = opts.home ?? orchestraHome();
  const now = opts.now ?? Date.now;
  settleOrphans(home);
  installFiringRecorder((kind, at) => recordFiring(home, MECHANISMS[kind].feature, at), now);
  timer = setInterval(() => sweepFeatureMechanisms(home), opts.sweepMs ?? MECHANISM_SWEEP_MS);
  timer.unref?.();
}

export function sweepFeatureMechanisms(home: string = orchestraHome()): void {
  drainKeeperFirings(home);
  sweepMechanismWatches();
}

export function stopFeatureMechanisms(): void {
  if (timer) clearInterval(timer);
  timer = null;
  installFiringRecorder(null);
  for (const d of stores.values()) {
    try {
      d.close();
    } catch {
      /* already closed */
    }
  }
  stores.clear();
}
