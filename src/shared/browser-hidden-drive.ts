// #406 / #1164 — driving a tab nobody is looking at. Pure: no Electron, no clock of its own.
//
// A tab the human cannot see is ATTACHED to the window, `setVisible(false)`'d and positioned OUTSIDE the window's content, throttled while idle. An agent
// action takes a LEASE: throttling off and, for a click / type / screenshot, the view is made visible again while still outside the window ("parked"), so
// Chromium draws it whatever the window does — no pane ever opened, another desktop workspace, DPMS off, a session lock — and nothing reaches the screen.
// Measured on Electron 45 under sway (scripts/measure-offscreen-drive.*, docs/codebase-map/browser-panel.md § Out-of-sight drive):
//   · a parked view answers after a load made while it was hidden, and after a navigation; click, type and wheel land;
//   · the FIRST capture after the view becomes visible can be the old frame (about half the time): a screenshot throws one capture away;
//   · a document loaded while hidden has NO frame for a moment (capture rejects, and Chromium drops input until one is presented): both wait for it;
//   · the same view moves into the human's pane (same page, tab and state). Electron 33 did none of this: parked views stayed empty.

export const LINGER_MS = 600; // the view stays parked and unthrottled this long after the last action (an agent's next command usually follows within it)
export const WATCHDOG_MS = 5000; // a lease nobody touched for this long is orphaned (its action died): force the flip-back — linger + 5 s at most
export const CAPTURE_DEADLINE_MS = 2000; // no frame by then (screenshot, click, type) = refused; a frame normally arrives in ≤ 60 ms, a fresh document in a few hundred

export type Surface = 'visible' | 'parked' | 'hidden' | 'detached';
export type ActionKind = 'capture' | 'input' | 'other';

export interface TabFacts {
  /** `visible` = on screen (the pane's tab); `parked` = visible to Chromium, outside the window (a lease); `hidden` = attached + setVisible(false); `detached` = not a child of the window. */
  surface: Surface;
}

export type ActionDecision =
  | { act: 'direct' } // on screen: nothing to do
  | { act: 'lease'; park: boolean } // throttling off around the action; `park` = the action needs frames or input, so the view is shown outside the window
  | { act: 'refuse'; reason: 'no-view'; message: string };

export const NO_FRAME_MESSAGE =
  'no frame arrived from this tab. retry in a moment; snapshot, eval, get and open still work, and `orchestra browser reload` rebuilds the page.';
export const BEYOND_VIEWPORT_MESSAGE =
  'a full-page (beyond-the-viewport) screenshot of a tab nobody is looking at is not supported: it would be cropped to the viewport. ' +
  'bring the tab to the front with `orchestra browser tab <ref>` and retry, or take the screenshot without --full.';
export const DEVICE_METRICS_MESSAGE =
  'a screenshot of a tab nobody is looking at does not honour Emulation.setDeviceMetricsOverride or clip.scale (it would come back at the wrong size): ' +
  'bring the tab to the front with `orchestra browser tab <ref>` and retry, or clear the emulation.';

/** Viewport of a tab whose pane was never measured. */
export const DEFAULT_VIEWPORT = { width: 1280, height: 800 } as const;
/** How far past the window's left edge a parked view sits (so its right edge is off screen too). */
export const PARK_MARGIN_PX = 100;

/** The rect of a tab that is not on screen: its pane's size (else {@link DEFAULT_VIEWPORT}), entirely left of the window's content. */
export function parkedBounds(pane: { width: number; height: number } | null | undefined): { x: number; y: number; width: number; height: number } {
  const width = pane && pane.width > 0 ? pane.width : DEFAULT_VIEWPORT.width;
  const height = pane && pane.height > 0 ? pane.height : DEFAULT_VIEWPORT.height;
  return { x: -(width + PARK_MARGIN_PX), y: 0, width, height };
}

/** What an agent action on a tab needs. Evaluate / navigate / get work on a hidden page; a screenshot, click, type and wheel need the view drawn. */
export function decideTabAction(i: { tab: TabFacts | null; kind: ActionKind }): ActionDecision {
  if (!i.tab) return { act: 'refuse', reason: 'no-view', message: 'the browser tab has no live view' };
  if (i.tab.surface === 'visible') return { act: 'direct' };
  return { act: 'lease', park: i.kind !== 'other' };
}

/**
 * Reference-counted leases. `acquire` says whether THIS call has to flip throttling off (the first holder); `release` starts the linger; `due`
 * lists what to flip back (the linger of a released lease elapsed) and what to force-release (a lease untouched for WATCHDOG_MS: its action died).
 * Pure bookkeeping: the caller owns the timer and the actual flips.
 */
interface Lease {
  holders: number;
  touchedAt: number;
  releaseAt: number | null; // set when holders reached 0: the flip-back time
  unthrottled: boolean;
}
export class LeaseBook {
  private readonly leases = new Map<string, Lease>();
  acquire(id: string, now: number): { flip: boolean } {
    const l = this.leases.get(id);
    if (!l) {
      this.leases.set(id, { holders: 1, touchedAt: now, releaseAt: null, unthrottled: true });
      return { flip: true };
    }
    l.holders += 1;
    l.touchedAt = now;
    l.releaseAt = null; // the linger is cancelled: the view is in use again
    const flip = !l.unthrottled;
    l.unthrottled = true;
    return { flip };
  }
  /** A command on the tab is still running / just ran: keeps the watchdog from calling its lease orphaned. */
  touch(id: string, now: number): void {
    const l = this.leases.get(id);
    if (l) l.touchedAt = now;
  }
  release(id: string, now: number): void {
    const l = this.leases.get(id);
    if (!l || l.holders === 0) return;
    l.holders -= 1;
    l.touchedAt = now;
    if (l.holders === 0) l.releaseAt = now + LINGER_MS;
  }
  /** Tabs whose view must go back to idle NOW. A lease with holders that nobody touched for WATCHDOG_MS is orphaned and forced. */
  due(now: number): { unflip: string[]; orphaned: string[] } {
    const unflip: string[] = [];
    const orphaned: string[] = [];
    for (const [id, l] of this.leases) {
      if (l.holders > 0 && now - l.touchedAt >= WATCHDOG_MS) {
        orphaned.push(id);
        unflip.push(id);
        this.leases.delete(id);
      } else if (l.holders === 0 && l.releaseAt !== null && now >= l.releaseAt) {
        unflip.push(id);
        this.leases.delete(id);
      }
    }
    return { unflip, orphaned };
  }
  /** The tab is gone (closed / destroyed / rebuilt): nothing to flip back. */
  forget(id: string): void {
    this.leases.delete(id);
  }
  /** Earliest time `due` will have something to report, or null when no lease is held. */
  nextWakeAt(): number | null {
    let t: number | null = null;
    for (const l of this.leases.values()) {
      const at = l.holders > 0 ? l.touchedAt + WATCHDOG_MS : (l.releaseAt ?? Infinity);
      if (t === null || at < t) t = at;
    }
    return t;
  }
  isHeld(id: string): boolean {
    return this.leases.has(id);
  }
  size(): number {
    return this.leases.size;
  }
}

/** A CDP `clip` (CSS px, scale) clamped into a frame of `w`×`h` device pixels (`dpr` device px per CSS px); null = the whole frame. */
export function cropRect(clip: { x: number; y: number; width: number; height: number } | undefined, w: number, h: number, dpr = 1): { x: number; y: number; width: number; height: number } | null {
  if (!clip || !(clip.width > 0) || !(clip.height > 0)) return null;
  const x = Math.max(0, Math.min(w - 1, Math.round(clip.x * dpr)));
  const y = Math.max(0, Math.min(h - 1, Math.round(clip.y * dpr)));
  const width = Math.max(1, Math.min(w - x, Math.round(clip.width * dpr)));
  const height = Math.max(1, Math.min(h - y, Math.round(clip.height * dpr)));
  return { x, y, width, height };
}

export const OUTSIDE_VIEWPORT_MESSAGE =
  'the element is not wholly inside the viewport, so its picture would be blank or cut. scroll it into view (`orchestra browser scrollintoview <ref>`) and retry; ' +
  'for one larger than the viewport, take a plain `screenshot`.';
/** A frame holds the viewport only: a clip (viewport CSS px) not wholly inside it would be clamped by {@link cropRect} into a wrong picture. */
export function clipOutsideViewport(clip: { x: number; y: number; width: number; height: number } | undefined, viewportW: number, viewportH: number): boolean {
  return !!clip && (clip.x < -1 || clip.y < -1 || clip.x + clip.width > viewportW + 1 || clip.y + clip.height > viewportH + 1);
}

/** A CDP screenshot that asks for content beyond the viewport (`captureBeyondViewport` with a `clip` larger than it): `capturePage()` can only return the viewport. */
export function clipBeyondViewport(params: { captureBeyondViewport?: unknown; clip?: { x: number; y: number; width: number; height: number } }, viewportW: number, viewportH: number): boolean {
  const c = params.clip;
  if (params.captureBeyondViewport !== true || !c) return false;
  return c.x + c.width > viewportW + 1 || c.y + c.height > viewportH + 1;
}

/** Why `capturePage()` cannot honour this CDP screenshot (it returns the viewport at the view's own scale), or null. */
export function hiddenCaptureRefusal(
  params: { captureBeyondViewport?: unknown; clip?: { x: number; y: number; width: number; height: number; scale?: number } },
  info: { deviceMetricsOverride?: boolean },
  viewportW: number,
  viewportH: number,
): string | null {
  if (clipBeyondViewport(params, viewportW, viewportH)) return BEYOND_VIEWPORT_MESSAGE;
  const scale = params.clip?.scale;
  if ((typeof scale === 'number' && scale !== 1) || info.deviceMetricsOverride) return DEVICE_METRICS_MESSAGE;
  return null;
}
