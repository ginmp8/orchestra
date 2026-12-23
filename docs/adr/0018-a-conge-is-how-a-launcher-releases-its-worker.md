---
status: accepted
date: 2026-12-23
---

# A Congé is how a launcher releases its finished worker

A finished worker stays live until someone archives it, and `orchestra workspace archive` acts at once, turn or not. We decide: the launcher gives a **Congé** (`orchestra workspace release <id>`), and the HOST carries it out with the existing archive once the worker is between turns. One function, `giveConge`, is the only path that gives one, and one rule, `congeRefusal`, decides who can take one (agent-spawned, local, not a Boucle member, with a live launcher).

- **Held** while the worker or a descendant is in a turn, its run is paused (until the Reprise), its Boucle command runs, a background task or Run terminal is live, or a Reliquat lives (the Veille's delay and stop, unchanged).
- **A `dispatch` wins**: one sent after the Congé cancels it; one sent to a worker the Congé archived unarchives that worker alone and is delivered. Seen by bus sequence (the CLI writes the bus directly), not by a hook in the send.
- **Recorded** on the workspace (`conge {by, at, outcome}`), so a restarted host carries a pending one out.
- **Reversible**: it archives; the worktree and branch stay.

## Considered options

- **The worker archives itself at its Stop** — rejected: the launcher is the one that judges the work finished, and a worker's own turn end says nothing about that.
- **`archive --when-idle`** — rejected: a second meaning for the human's verb, and no place for the dispatch rule.
- **A Congé as a bus message kind** — rejected: the state belongs to one workspace and must be read by the host sweep; the record is enough.
