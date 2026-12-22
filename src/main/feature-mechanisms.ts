// #1048 — the mécanismes' firings and effects, in the feature store (#1045). A row holds a feature id, a day and an outcome: never a workspace id.
// An effect not yet decided is PENDING while the host that fired it lives; once that host is gone nothing can observe it any more: UNKNOWN.

import fs from 'node:fs';
import path from 'node:path';
import { hostAlive, hostToken, readFeatureRows, writeFeatureStore } from './feature-store.ts';
import { orchestraHome } from './platform/index.ts';
import { log } from './logger.ts';
import { installFiringRecorder, mechanismFired, sweepMechanismWatches, type FiringHandle } from './feature-watch.ts';
import { MECHANISMS, type FiringOutcome, type MechanismKind } from '../shared/feature-effects.ts';
import { dayOf, daysBefore, mechanismFiguresOf, type MechanismFigures } from '../shared/feature-report.ts';

export type { FiringHandle, MechanismFigures };

export const MECHANISM_SWEEP_MS = 5_000;

let failureLogged = false;
const failed = (what: string, e?: unknown): void => {
  if (failureLogged) return;
  failureLogged = true;
  log.warn(`feature-mechanisms: ${what} failed (logged once; the report shows the gap)`, e);
};

const NO_HANDLE: FiringHandle = { settle: () => {} };

/** One firing of `feature`, source host, pending until settled. Never throws. */
export function recordFiring(home: string, feature: string, at: number = Date.now()): FiringHandle {
  try {
    let id: number | bigint = 0;
    const written = writeFeatureStore(home, Date.now(), (db) => {
      id = db.prepare("INSERT INTO firings (day, feature, source, host) VALUES (?,?,'host',?)").run(dayOf(at), feature, hostToken(home)).lastInsertRowid;
      db.prepare('INSERT OR IGNORE INTO counted_since (feature, day) VALUES (?, ?)').run(feature, dayOf(at));
    });
    if (!written) {
      failed('recording a firing');
      return NO_HANDLE;
    }
    return {
      settle: (outcome: FiringOutcome) => {
        if (!writeFeatureStore(home, Date.now(), (db) => db.prepare('UPDATE firings SET effect = ? WHERE id = ? AND effect IS NULL').run(outcome, id))) failed('settling a firing');
      },
    };
  } catch (e) {
    failed('recording a firing', e);
    return NO_HANDLE;
  }
}

/** The firings of `feature` over the last `sinceDays` days (today included). Never throws. */
export function mechanismFigures(home: string, feature: string, sinceDays: number, now: number = Date.now()): MechanismFigures {
  return mechanismFiguresOf(readFeatureRows(home, now).firings.filter((r) => r.feature === feature), daysBefore(now, sinceDays - 1), dayOf(now));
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

/** Counting starts: each mécanisme's « counted since », and the pending firings of hosts that are gone become unknown. */
function openCounting(home: string, now: number): void {
  const opened = writeFeatureStore(home, now, (db) => {
    const seed = db.prepare('INSERT OR IGNORE INTO counted_since (feature, day) VALUES (?, ?)');
    for (const m of Object.values(MECHANISMS)) seed.run(m.feature, dayOf(now));
    const hosts = db.prepare('SELECT DISTINCT host FROM firings WHERE effect IS NULL').all() as Array<{ host: string }>;
    const own = hostToken(home);
    for (const { host } of hosts) {
      if (host !== own && !hostAlive(home, host)) db.prepare("UPDATE firings SET effect = 'unknown' WHERE effect IS NULL AND host = ?").run(host);
    }
  });
  if (!opened) failed('opening the feature store');
}

let timer: ReturnType<typeof setInterval> | null = null;

/** Start counting (idempotent) — called once by the host, before any mécanisme starts. */
export function startFeatureMechanisms(opts: { home?: string; now?: () => number; sweepMs?: number } = {}): void {
  if (timer) return;
  const home = opts.home ?? orchestraHome();
  const now = opts.now ?? Date.now;
  openCounting(home, Date.now());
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
}
