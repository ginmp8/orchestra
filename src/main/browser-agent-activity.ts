// The live half of the « an agent is browsing » mark (#1165): fed by the `/browser` route and the CDP proxy's agent commands
// (browser-cdp-host.ts — never by design mode, which is the human's), pushed WHOLESALE to the sidebar on every change.
import { AgentBrowsingBook, type AgentBrowsing } from '../shared/browser-agent-activity.ts';
import { platform } from './platform/index.ts';

const book = new AgentBrowsingBook();
let timer: ReturnType<typeof setTimeout> | null = null;
let published = '[]';

function publish(): void {
  const list = book.marked(Date.now());
  const key = JSON.stringify(list);
  if (key !== published) {
    published = key;
    platform.broadcast('browser:agentBrowsing', list);
  }
  if (timer) clearTimeout(timer);
  timer = null;
  const at = book.nextExpiryAt();
  if (at !== null) {
    timer = setTimeout(publish, Math.max(25, at - Date.now()));
    timer.unref?.();
  }
}

/** The agent called the CLI, or opened / switched to `tabId`. */
export function noteAgentSign(wsId: string, tabId?: string): void {
  book.sign(wsId, Date.now(), tabId);
  publish();
}

/** A command of the agent starts on `tabId`; call the result when it settles. */
export function noteAgentCommand(wsId: string, tabId: string): () => void {
  const end = book.start(wsId, tabId, Date.now());
  publish();
  return () => {
    end(Date.now());
    publish();
  };
}

/** The workspace's panel is gone (archive / delete): no mark. */
export function forgetAgentBrowsing(wsId: string): void {
  book.forget(wsId);
  publish();
}

export function listAgentBrowsing(): AgentBrowsing[] {
  return book.marked(Date.now());
}
