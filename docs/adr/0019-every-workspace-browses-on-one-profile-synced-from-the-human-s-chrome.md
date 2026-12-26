---
status: accepted
date: 2026-12-25
---

# Every workspace browses on one profil principal, kept signed in from the human's Chrome

ADR 0010 made every panel start signed out and let only the human attach a profil navigateur, one workspace at a time. In practice nobody attached one: agents went to the human's own Chrome instead, which asks him to authorise debugging again and again. We reverse the default. Every workspace, agent-spawned ones included, carries the one **profil principal**; the human can put a workspace in navigation éphémère. The **synchro Chrome** copies sign-ins from his Chrome, one way and continuously, and the **connexion assistée** signs in from 1Password when a sign-in has expired. Decided with the maintainer in a grilling session (2026-12-25).

## Considered options

- **Separate everyday and sensitive profiles**: rejected by the maintainer. He accepts that any agent can act on any site he is signed in to, production admin included.
- **Attach agents to the human's Chrome**: what we are leaving. It costs an authorisation per session and shares his windows.
- **Copy Chrome's local storage too**: rejected. Reading it under a running Chrome is fragile, and the connexion assistée covers those sites.
- **Give agents the vault**: rejected. Secrets would land in transcripts.
- **1Password service account**: rejected. It needs no approval but cannot read the built-in personal vaults, so items would have to be copied.
- **The 1Password extension in the panel**: does not run in Electron (measured on 33; on 45.8.2 `chrome.privacy` and `chrome.windows`, which it needs, are still missing — the extension itself was not re-tried).

## Consequences

- Supersedes the default and the "only the human attaches" rule of ADR 0010. Its other rules stand: cookies unencrypted on disk, the limits on what CDP can lift from the jar.
- **Replaced by ADR 0016 (2026-12-26, #1187):** « human-only profile management » (a rule kept from ADR 0010) and, in the synchro Chrome, « no agent can change these settings » (#1162): agents manage profiles (`orchestra profile …`) and the synchro (`orchestra chrome-sync …`) with the human's authority. « The human can put a workspace in navigation éphémère » holds for an agent too.
- A site that rotates its token on each use may sign the human's Chrome out when the panel rotates first. The answer is a **site exclu**.
- The connexion assistée never hands the secret to the agent, but the agent drives the page: a hostile one could read a field once it is filled.
- 1Password approves per terminal (measured: four detached calls asked four times, three calls in one terminal asked once), so all requests go through one terminal Orchestra owns.
- Electron must stay recent: some sites refuse an old Chromium (measured: one refuses 130 and accepts 156 with the same cookies).
