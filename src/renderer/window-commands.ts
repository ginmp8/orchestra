// #1187 — what the window does when a command passes it an order (main/window-commands.ts asks, this answers): open a panel, arm design mode, hand a
// picked element to the composer, re-read what a command changed, read / write a preference. Pure: the store and the preference modules are injected.
import type { DesignPick } from '../shared/design-mode';
import type { WindowCommand, WindowCommandEnvelope, WindowCommandReply, WindowPrefs } from '../shared/window-verbs.ts';

export type RefreshKind = Extract<WindowCommand, { kind: 'refresh' }>['what'] | 'prefs';

export interface WindowCommandDeps {
  isPanelOpen(wsId: string): boolean;
  setPanelOpen(wsId: string, open: boolean): void;
  setDesignArmed(wsId: string, armed: boolean): void;
  addDesignPick(wsId: string, pick: DesignPick): void;
  refresh(what: RefreshKind): void;
  prefs(): WindowPrefs;
  soundIds(): readonly string[];
  setSound(id: string): void;
  setSidebar(next: WindowPrefs['sidebar']): void;
  setTranscript(next: WindowPrefs['transcript']): void;
  setVoiceDictionary(raw: string): void;
}

/** The numeric preferences and their limits (the sliders' of Settings > Sidebar appearance; window-commands.test.ts pins them to it). */
export const PREF_LIMITS = {
  'sidebar.font': { group: 'sidebar', field: 'font', min: 10, max: 14 },
  'sidebar.row-height': { group: 'sidebar', field: 'rowH', min: 20, max: 36 },
  'sidebar.gap': { group: 'sidebar', field: 'gap', min: 0, max: 8 },
  'transcript.font': { group: 'transcript', field: 'font', min: 12, max: 17 },
  'transcript.column': { group: 'transcript', field: 'col', min: 600, max: 1600 },
} as const;

function setPref(deps: WindowCommandDeps, key: string, value: unknown): void {
  if (key === 'sound') {
    const ids = deps.soundIds();
    if (typeof value !== 'string' || !ids.includes(value)) throw new Error(`no sound "${String(value)}" — one of: ${ids.join(', ')}`);
    deps.setSound(value);
  } else if (key === 'voice-dictionary') {
    if (typeof value !== 'string') throw new Error('the voice dictionary is text');
    deps.setVoiceDictionary(value);
  } else if (Object.hasOwn(PREF_LIMITS, key)) {
    const l = PREF_LIMITS[key as keyof typeof PREF_LIMITS];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < l.min || value > l.max) throw new Error(`${key} is a number ${l.min}…${l.max}`);
    const now = deps.prefs();
    if (l.group === 'sidebar') deps.setSidebar({ ...now.sidebar, [l.field]: value });
    else deps.setTranscript({ ...now.transcript, [l.field]: value });
  } else {
    throw new Error(`no window preference "${key}" — one of: sound, voice-dictionary, ${Object.keys(PREF_LIMITS).join(', ')}`);
  }
  deps.refresh('prefs');
}

export function runWindowCommand(command: WindowCommand, deps: WindowCommandDeps): unknown {
  switch (command.kind) {
    case 'panel':
      deps.setPanelOpen(command.wsId, command.open);
      return command.open;
    case 'panel-open':
      return deps.isPanelOpen(command.wsId);
    case 'design':
      deps.setDesignArmed(command.wsId, command.armed);
      return command.armed;
    case 'design-picked':
      deps.addDesignPick(command.wsId, command.pick);
      deps.setDesignArmed(command.wsId, false);
      return null;
    case 'refresh':
      deps.refresh(command.what);
      return null;
    case 'prefs-get':
      return deps.prefs();
    case 'prefs-set':
      setPref(deps, command.key, command.value);
      return null;
    default:
      throw new Error(`this window does not know the order "${(command as { kind: string }).kind}" — restart Orchestra`);
  }
}

/** One envelope → the reply the app waits for (never a silence). */
export function answerWindowCommand(order: WindowCommandEnvelope, deps: WindowCommandDeps): WindowCommandReply {
  try {
    return { ok: true, result: runWindowCommand(order.command, deps) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
