// #1187 (ADR 0016) — the actions the WINDOW owns (the panel, the profils navigateur, the synchro Chrome, design mode, a Bloc HTML's link):
// each entry names a FRONTEND_ONLY member, and /call serves it through the attached app (main/call-window.ts) — the same function the window calls.
// The `settings`, `account` and prefs entries of the same kind live in cli-registry-settings.ts (their noun has its own front).
import type { CliArg, CliRegistryEntry } from './cli-registry.ts';

const pos = (name: string, type: CliArg['type'] = 'string', required = true): CliArg => ({ name, type, required, positional: true });
const TARGET: CliArg = { name: 'target', type: 'workspace', required: true, positional: true };
const e = (noun: string, verb: string, method: string, help: string, o: { writes: boolean; target?: boolean; args?: CliArg[] }): CliRegistryEntry => ({
  noun, verb, method, args: [...(o.target ? [TARGET] : []), ...(o.args ?? [])], writes: o.writes, secret: false, targetRequired: o.target === true, help,
});
const read = (noun: string, verb: string, method: string, help: string, o: { target?: boolean; args?: CliArg[] } = {}) => e(noun, verb, method, help, { writes: false, ...o });
const write = (noun: string, verb: string, method: string, help: string, o: { target?: boolean; args?: CliArg[] } = {}) => e(noun, verb, method, help, { writes: true, ...o });
const t = { target: true };

export const WINDOW_REGISTRY_ENTRIES: readonly CliRegistryEntry[] = [
  // profils navigateur — the records are the daemon's: list / create / rename / attach work with no app open
  read('profile', 'list', 'browserProfiles', 'The browser profiles (the oldest is the profil principal)'),
  write('profile', 'create', 'browserProfileCreate', 'Create a browser profile', { args: [pos('name')] }),
  write('profile', 'rename', 'browserProfileRename', 'Rename a browser profile (id or name; not the profil principal)', { args: [pos('profile'), pos('name')] }),
  write('profile', 'delete', 'browserProfileDelete', 'DESTRUCTIVE: delete a browser profile and erase its stored cookies and sign-ins, for good (id or name; needs the app open)', { args: [pos('profile')] }),
  write('profile', 'attach', 'browserProfileAttach', 'Put a workspace in navigation éphémère (`ephemeral`: signed out, nothing kept) or back on the profil principal (its id or name)', { ...t, args: [pos('profile')] }),
  // synchro Chrome — works with no app open (the next app run applies it)
  read('chrome-sync', 'state', 'chromeSyncState', 'The synchro Chrome: on or off, the excluded sites, the last pass and why it failed'),
  write('chrome-sync', 'set', 'chromeSyncSetEnabled', 'Turn the synchro Chrome on or off (`set on` / `set off`)', { args: [pos('enabled', 'boolean')] }),
  write('chrome-sync', 'exclude', 'chromeSyncExclude', 'Leave a site (and its subdomains) out of the synchro; the panel keeps its own sign-in there', { args: [pos('site')] }),
  write('chrome-sync', 'include', 'chromeSyncInclude', 'Take a site off the excluded list; the synchro resumes for it', { args: [pos('site')] }),
  // the Browser panel of any workspace (`orchestra browser` stays the agent's own page driver)
  write('panel', 'open', 'browserShow', "Open a workspace's browser panel (shown when the window is on that workspace; never changes the workspace shown)", t),
  write('panel', 'close', 'browserHide', "Close a workspace's browser panel", t),
  read('panel', 'state', 'browserState', 'The panel of a workspace: open or not, tabs, URL, profile', t),
  write('panel', 'navigate', 'browserNavigate', "Load a URL in a workspace's active tab (never takes the keyboard)", { ...t, args: [pos('url')] }),
  write('panel', 'back', 'browserBack', 'Go back in the active tab', t),
  write('panel', 'forward', 'browserForward', 'Go forward in the active tab', t),
  write('panel', 'reload', 'browserReload', 'Reload the active tab', t),
  write('panel', 'tab-new', 'browserTabNew', 'Open a tab (with an optional URL)', { ...t, args: [pos('url', 'string', false)] }),
  write('panel', 'tab-activate', 'browserTabActivate', 'Bring a tab to the front (id from `panel state`)', { ...t, args: [pos('tab')] }),
  write('panel', 'tab-close', 'browserTabClose', "Close a tab, the human's tabs included (the page is gone)", { ...t, args: [pos('tab')] }),
  read('panel', 'browsing', 'browserAgentBrowsing', 'The workspaces whose agent is browsing right now (the sidebar mark)'),
  write('panel', 'design-arm', 'browserDesignArm', 'Arm design mode: the next click on the page picks that element', t),
  write('panel', 'design-disarm', 'browserDesignDisarm', 'Disarm design mode', t),
  write('panel', 'design-result', 'browserDesignPoll', 'Read the last element picked in design mode (selector, HTML, styles, screenshot file); null = nothing yet', t),
  // a Bloc HTML's pending link: the human's consent to leave it
  read('bloc', 'pending', 'blocNavigationPending', 'The link a Bloc HTML asks to open (id + full URL), or null'),
  write('bloc', 'answer', 'answerBlocNavigation', 'Answer that link by its id: `yes` opens it in the default browser, `no` dismisses it', { args: [pos('id'), pos('open', 'boolean')] }),
  write('app', 'open-url', 'openExternal', "Open a URL in the human's default browser", { args: [pos('url')] }),
  write('log', 'reveal', 'revealLogs', 'Show the log file in the file manager'),
];
