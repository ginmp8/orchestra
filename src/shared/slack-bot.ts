// Bot slack — settings + health types (#813). Pure. The two tokens are NEVER in these types: they live in the keyring
// (src/main/secrets.ts) and cross to the Slack process once, over its private fd-3 channel.
import { DEFAULT_WAIT_SEND, formatClock, parseClock, WAIT_DELAY_MAX_MIN, type WaitSendSettings } from './wait-send-rule.ts';

/** #1139: `waitDelayMin` / `quietStart` / `quietEnd` say when what waits for the owner is sent to him. */
export interface SlackBotSettings extends WaitSendSettings {
  /** Off by default: nothing runs and nothing connects until the owner enables it. */
  enabled: boolean;
  /** The owner's Slack user id (`U…`): the ONLY author whose mention runs anything. */
  slackUserId: string;
  /** Path of the registered repo a fresh demande starts in. */
  defaultRepo: string;
  /** #1138: post what waits for the owner in his direct messages. On by default (#1139); a repo can be switched off (`RepoEntry.slackWaitMessages`). */
  waitMessages?: boolean;
}

export const DEFAULT_SLACK_BOT_SETTINGS: SlackBotSettings = { enabled: false, slackUserId: '', defaultRepo: '', waitMessages: true, ...DEFAULT_WAIT_SEND };

export type SlackBotHealth = { state: 'off' } | { state: 'connected' } | { state: 'disconnected'; reason?: string };

export interface SlackBotView {
  settings: SlackBotSettings;
  health: SlackBotHealth;
}

export const SLACK_USER_ID_RE = /^[UW][A-Z0-9]{2,31}$/;

export function normalizeSlackBotSettings(raw: Partial<SlackBotSettings> | undefined | null): SlackBotSettings {
  const r = raw ?? {};
  const slackUserId = typeof r.slackUserId === 'string' ? r.slackUserId.trim() : '';
  return {
    // Fail closed: a missing / malformed owner id can never leave the feature on.
    enabled: r.enabled === true && SLACK_USER_ID_RE.test(slackUserId),
    slackUserId,
    defaultRepo: typeof r.defaultRepo === 'string' ? r.defaultRepo.trim() : '',
    waitMessages: r.waitMessages !== false,
    waitDelayMin: isWaitDelay(r.waitDelayMin) ? r.waitDelayMin : DEFAULT_WAIT_SEND.waitDelayMin,
    quietStart: clockOr(r.quietStart, DEFAULT_WAIT_SEND.quietStart),
    quietEnd: clockOr(r.quietEnd, DEFAULT_WAIT_SEND.quietEnd),
  };
}

const isWaitDelay = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= WAIT_DELAY_MAX_MIN;
const clockOr = (v: unknown, fallback: string): string => {
  const at = parseClock(v);
  return at === null ? fallback : formatClock(at);
};

export type SlackBotPatchResult = { ok: true; settings: SlackBotSettings } | { ok: false; error: string };

export function patchSlackBotSettings(current: SlackBotSettings, patch: Partial<SlackBotSettings>): SlackBotPatchResult {
  const merged = { ...current, ...patch };
  const slackUserId = typeof merged.slackUserId === 'string' ? merged.slackUserId.trim() : '';
  if (slackUserId && !SLACK_USER_ID_RE.test(slackUserId)) return { ok: false, error: 'Slack user id looks like U0123ABCD' };
  if (merged.enabled === true && !slackUserId) return { ok: false, error: 'set your Slack user id before enabling the bot' };
  if (patch.waitDelayMin !== undefined && !isWaitDelay(patch.waitDelayMin)) return { ok: false, error: `the delay is a whole number of minutes, 0 to ${WAIT_DELAY_MAX_MIN}` };
  for (const at of [patch.quietStart, patch.quietEnd]) if (at !== undefined && parseClock(at) === null) return { ok: false, error: 'quiet hours are written HH:MM (the same start and end = none)' };
  return { ok: true, settings: normalizeSlackBotSettings(merged) };
}

/** What Settings reads: the view plus which tokens are stored (their value never crosses IPC). */
/** #1082: whether the owner's direct messages are heard by écoutes, and why not. */
export interface SlackDmCoverage {
  covered: boolean;
  reason?: string;
}

export const SLACK_DM_NO_TOKEN = 'no user token (Settings > Bot Slack)';

export interface SlackBotSettingsView extends SlackBotView {
  tokens: { bot: boolean; app: boolean; user: boolean };
  directMessages: SlackDmCoverage;
  /** ms epoch the last demande slack ARRIVED (an owner event that reached start / send / answer), null = none yet (#817). */
  lastDemandeAt: number | null;
}
export type SlackBotSetResult = { ok: true; view: SlackBotSettingsView } | { ok: false; error: string; view: SlackBotSettingsView };

/** Slack token shapes (`xoxb-…` bot, `xapp-…` app-level, `xoxp-…` user): main scrubs them from anything the Slack process prints
 *  before it reaches a log — the process never prints one, this is the second lock. */
export function redactSlackTokens(line: string): string {
  return line.replace(/\bx(?:ox[a-z]|app)-[A-Za-z0-9-]{6,}/g, '[redacted-slack-token]');
}
