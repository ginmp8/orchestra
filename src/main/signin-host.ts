// #1163 — the connexion assistée wired to the app that holds the panel: the workspace's active tab, `op` on this computer, the notice the
// human reads before approving, and the secrets the CDP proxy must keep to itself.
import fs from 'node:fs';
import path from 'node:path';
import { Notification } from 'electron';
import * as bp from './browser-panel.ts';
import { platform } from './platform/index.ts';
import { scoped } from './logger.ts';
import { ConnexionAssistee, type SignInNotice, type SignInPage } from './signin.ts';
import { OpTerminal } from './signin-op-terminal.ts';
import { SecretScrubber, type SignInOutcome } from '../shared/signin.ts';

const slog = scoped('sign-in');

const APPROVAL_MS = Number(process.env.ORCHESTRA_SIGNIN_APPROVAL_MS) > 0 ? Number(process.env.ORCHESTRA_SIGNIN_APPROVAL_MS) : 90_000;
/** Electron's own worlds are 0 (the page) and 999 (context isolation). */
const WORLD_ID = 1163;
const SCRIPT_MAX_MS = 5_000;

/** Every secret this app has filled: whatever leaves it over CDP is scrubbed of them (browser-cdp-host.ts). */
export const signInScrubber = new SecretScrubber();

const terminal = new OpTerminal();

/** `ORCHESTRA_OP_BIN` when set (and nothing else — a rig must never fall back to the human's `op`), else `op` on the PATH. */
function opBin(): string | null {
  const runnable = (p: string): boolean => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  const forced = process.env.ORCHESTRA_OP_BIN;
  if (forced) return runnable(forced) ? forced : null;
  return (process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, 'op')).find(runnable) ?? null;
}

function notify(n: SignInNotice): void {
  platform.broadcast('browser:signin', n);
  if (!n.pending) return;
  slog.info(`workspace ${n.wsId} asks to sign in to ${n.site}`);
  try {
    new Notification({ title: `${n.wsName} veut se connecter à ${n.site}`, body: 'Approuvez dans 1Password.' }).show();
  } catch {
    /* notifications unsupported on this desktop: the banner stays */
  }
}

const assistee = new ConnexionAssistee({ opBin, terminal, secret: (s) => signInScrubber.add(s), notify, approvalMs: APPROVAL_MS });

/** The active tab as the connexion assistée sees it, held awake while it works (it may be a tab nobody is looking at). */
async function openPage(wsId: string): Promise<{ page: SignInPage; done(): void } | null> {
  const tab = bp.getActiveTab(wsId);
  const wc = tab && bp.tabContents(wsId, tab.id);
  if (!tab || !wc || !/^https?:/i.test(wc.getURL())) return null;
  const lease = await bp.beginAgentAction(wsId, tab.id, 'other');
  const page: SignInPage = {
    run: (code) => {
      lease.touch();
      if (wc.isDestroyed()) return Promise.reject(new Error('the browser tab was closed'));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('the page did not answer')), SCRIPT_MAX_MS);
      });
      return Promise.race([wc.executeJavaScriptInIsolatedWorld(WORLD_ID, [{ code }]), late]).finally(() => clearTimeout(timer));
    },
    // Electron queues a script while the main frame loads: wait instead of piling calls on it
    loading: () => !wc.isDestroyed() && wc.isLoadingMainFrame(),
  };
  return { page, done: () => lease.end() };
}

export function signIn(req: { wsId: string; wsName?: string; item?: string; expiresAt?: number }): Promise<SignInOutcome> {
  return assistee.request({
    wsId: req.wsId,
    wsName: req.wsName || req.wsId,
    ...(req.item !== undefined ? { item: req.item } : {}),
    ...(req.expiresAt !== undefined ? { expiresAt: req.expiresAt } : {}),
    page: () => openPage(req.wsId),
  });
}

export function disposeSignIn(): void {
  terminal.dispose();
}
