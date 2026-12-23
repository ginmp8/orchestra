// #1079 — the one feed of the écoutes to every view: the OPEN ones (read through #1075's store), each with its channel's name, plus whether Slack hears anything.
// Recomputed on every store change and every Slack health change; pushed only when what a view shows changed. Electron-free: the Slack ports are injected.

import { closeSlackEcoute, listSlackEcoutes, onSlackEcoutesChanged } from './slack-ecoute.ts';
import type { SlackEcouteSnapshot } from '../shared/slack-ecoute-view.ts';

export interface SlackEcouteViewsDeps {
  /** True while nothing is heard. */
  down: () => boolean;
  /** #1082: false = the owner's direct messages are not heard. */
  directMessages?: () => boolean;
  /** The channel's name from Slack; rejects or resolves undefined when Slack cannot say. */
  channelName: (channel: string) => Promise<string | undefined>;
  push: (snapshot: SlackEcouteSnapshot) => void;
}

export interface SlackEcouteViews {
  snapshot: () => SlackEcouteSnapshot;
  /** The human's Stop: true when the écoute was open. */
  stop: (id: string) => boolean;
  /** Call on every Slack health change. */
  refresh: () => void;
  dispose: () => void;
}

export function createSlackEcouteViews(deps: SlackEcouteViewsDeps): SlackEcouteViews {
  const names = new Map<string, string>();
  const asked = new Set<string>();
  let rev = 0;
  let last = '';
  let pushed = 0;

  const resolve = (channel: string): void => {
    if (names.has(channel) || asked.has(channel) || deps.down()) return;
    asked.add(channel);
    deps.channelName(channel).then(
      (name) => {
        asked.delete(channel);
        if (!name) return;
        names.set(channel, `#${name}`);
        refresh();
      },
      () => void asked.delete(channel), // asked again at the next change
    );
  };

  const snapshot = (): SlackEcouteSnapshot => {
    const ecoutes = listSlackEcoutes().map((e) => ({ ...e, channelName: names.get(e.channel) ?? e.channel })).sort((a, b) => a.openedAt - b.openedAt);
    const next = { down: deps.down(), ...(deps.directMessages?.() === false ? { noDirectMessages: true as const } : {}), ecoutes };
    const json = JSON.stringify(next);
    if (json !== last) {
      last = json;
      rev = Math.max(rev + 1, Date.now()); // also newer than a previous host process's snapshots
    }
    for (const e of ecoutes) resolve(e.channel);
    return { rev, ...next };
  };

  /** `rev` moved since the last PUSH (a pull may have computed it first): every window must still hear it. */
  function refresh(): void {
    const s = snapshot();
    if (s.rev === pushed) return;
    pushed = s.rev;
    deps.push(s);
  }

  const off = onSlackEcoutesChanged(refresh);
  return { snapshot, stop: (id) => closeSlackEcoute(id), refresh, dispose: off };
}
