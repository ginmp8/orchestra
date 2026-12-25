// « An agent is browsing » (#1165, spec #1157): which workspaces the sidebar marks, and which tab the mark opens. PURE: no clock, no timer,
// no Electron — the caller passes `now`. A sign is an `orchestra browser` call, or a CDP command of the agent that acts on a tab.

/** The mark stays this long after the agent's last sign, then goes away (the docs name this delay: browser-panel.md). */
export const AGENT_BROWSING_LINGER_MS = 30_000;
/** A command still running keeps the mark at most this long: a hung one (a never-resolving `awaitPromise`) must not hold it for ever. */
export const AGENT_BROWSING_COMMAND_MAX_MS = 120_000;

/** One marked workspace. `tabId` = the tab of the agent's latest command (absent until one acted on a tab). */
export interface AgentBrowsing {
  wsId: string;
  tabId?: string;
}

interface Entry {
  lastSignAt: number;
  tabId?: string;
  /** Start time of every command still running. */
  running: Set<{ since: number }>;
}

export class AgentBrowsingBook {
  private readonly entries = new Map<string, Entry>();

  private entry(wsId: string, now: number): Entry {
    let e = this.entries.get(wsId);
    if (!e) {
      e = { lastSignAt: now, running: new Set() };
      this.entries.set(wsId, e);
    }
    e.lastSignAt = now;
    return e;
  }

  /** The agent is on `tabId` (a tab it opened or switched to), or just called the CLI (no tab). */
  sign(wsId: string, now: number, tabId?: string): void {
    const e = this.entry(wsId, now);
    if (tabId !== undefined) e.tabId = tabId;
  }

  /** A command on `tabId` starts; call the result with the time it settled (idempotent). A workspace forgotten meanwhile stays forgotten. */
  start(wsId: string, tabId: string, now: number): (endedAt: number) => void {
    const e = this.entry(wsId, now);
    e.tabId = tabId;
    const run = { since: now };
    e.running.add(run);
    return (endedAt) => {
      if (!e.running.delete(run)) return;
      e.lastSignAt = endedAt;
    };
  }

  forget(wsId: string): void {
    this.entries.delete(wsId);
  }

  private expiresAt(e: Entry): number {
    let at = e.lastSignAt + AGENT_BROWSING_LINGER_MS;
    for (const r of e.running) at = Math.max(at, r.since + AGENT_BROWSING_COMMAND_MAX_MS);
    return at;
  }

  /** The marked workspaces at `now`, sorted by id; the stale ones are dropped. */
  marked(now: number): AgentBrowsing[] {
    const out: AgentBrowsing[] = [];
    for (const [wsId, e] of this.entries) {
      if (now >= this.expiresAt(e)) this.entries.delete(wsId);
      else out.push({ wsId, ...(e.tabId !== undefined ? { tabId: e.tabId } : {}) });
    }
    return out.sort((a, b) => a.wsId.localeCompare(b.wsId));
  }

  /** When {@link marked} changes next with no new sign; null = nothing is marked. */
  nextExpiryAt(): number | null {
    let next: number | null = null;
    for (const e of this.entries.values()) {
      const at = this.expiresAt(e);
      if (next === null || at < next) next = at;
    }
    return next;
  }
}
