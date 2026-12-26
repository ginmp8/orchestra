// Test support (not a test: the runner only picks up *.test.ts) — a replica of Electron 45.8.2's `parseFeatures` and of the options merge in `openGuestWindow`
// (lib/browser/parse-features-string.ts, guest-window-manager.ts), so the popup tests feed the window factory exactly what Electron hands a `createWindow` factory.

const NUMERIC = new Set(['top', 'left', 'innerWidth', 'innerHeight', 'x', 'y', 'width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'opacity']);
/** The only window options a page's features string may set; every other key is dropped. */
const ALLOWED = new Set([
  'top', 'left', 'innerWidth', 'innerHeight', 'x', 'y', 'width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight', 'opacity',
  'show', 'center', 'useContentSize', 'frame', 'transparent', 'hasShadow', 'movable', 'closable', 'focusable', 'minimizable', 'maximizable', 'fullscreenable',
  'alwaysOnTop', 'skipTaskbar', 'modal', 'acceptFirstMouse', 'autoHideMenuBar', 'enableLargerThanScreen', 'paintWhenInitiallyHidden', 'roundedCorners',
  'thickFrame', 'disableAutoHideCursor', 'hiddenInMissionControl', 'title', 'backgroundColor', 'tabbingIdentifier', 'titleBarStyle', 'vibrancy',
  'visualEffectState', 'backgroundMaterial',
]);

function coerce(k: string, v: string | undefined): unknown {
  if (k === 'opacity') return parseFloat(v as string);
  if (NUMERIC.has(k)) return parseInt(v as string, 10);
  switch (v) {
    case 'true': case '1': case 'yes': case undefined: return true;
    case 'false': case '0': case 'no': return false;
    default: return v;
  }
}

/** Electron's parse of a `window.open` features string: comma-separated, key before the first `=`, trimmed, case-sensitive; only allowed window options survive. */
export function parseFeatures(features: string): Record<string, unknown> {
  const t: Record<string, unknown> = {};
  for (const item of features.split(',')) {
    const [k, v] = item.split('=').map((x) => x.trim());
    if (k) t[k] = coerce(k, v);
  }
  if (t.left !== undefined) t.x = t.left;
  if (t.top !== undefined) t.y = t.top;
  return Object.fromEntries(Object.entries(t).filter(([k]) => ALLOWED.has(k)));
}

/** What `createWindow` receives: `{ webContents: guest, ...{ show:true, width:800, height:600, ...parsed(features), ...overrideBrowserWindowOptions } }`. */
export function electronMerge(guest: unknown, features: string, override: object = {}): Record<string, unknown> {
  return { webContents: guest, ...{ show: true, width: 800, height: 600, ...parseFeatures(features), ...override } };
}
