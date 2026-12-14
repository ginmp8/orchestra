---
status: accepted
date: 2026-12-14
---

# The CLI drives the whole app with the human's authority, through one generated grammar

Lucas wants an agent to drive Orchestra entirely — everything he does in the window — without the window (spec #890). The CLI reached about 37 hand-written socket routes while the host exposes 153 methods and 28 push subscriptions (`HOST_API_METHODS` / `HOST_PUSH_SUBSCRIPTIONS`), under verbs that follow no single grammar.

We decide:

- **One grammar, generated.** `orchestra <noun> <verb> [target] [--flags]` comes from ONE registry (`src/shared/cli-registry.ts`: noun, verb, host method, typed args, writes?, secret?, target required?, help line). Help, argument parsing and validation are derived from it. A test fails when a host method / subscription has no entry (or sits in the transitional `PENDING_METHODS` list) and when an entry names no host method, so a new UI capability cannot ship without its command.
- **One host route.** `POST /call` on the hooks socket takes `{id, key, method, args, target?}`, checks the method is a registry entry, resolves the caller (ADR 0008) and the target (id, branch name or handle) on the HOST, calls the existing handler table (the one the daemon forwards to an attached app), and answers `{ok, result}`. No per-method route.
- **Any caller acts with the human's authority.** There is no per-position right and no confirmation flag (`--yes`): the journal and the two refusals below are the guards. The refusals are **self-approval** (answering the permission request or question of one's OWN session, caller = target) and a **secret in argv** (a secret is read from stdin only and never echoed). Both are added at the route's `REFUSALS` seam by their tickets.
- **Every write is journaled.** One JSONL line under `ORCHESTRA_HOME` per write call — time, caller workspace resolved by the host, method, target, ok / refused + reason, never the arguments. Reads leave none. `orchestra log calls [--ws X] [--since D]` reads it.
- **Old verbs stay** as deprecated aliases (a stderr hint, a host counter in `bus-status`) until the counter has read zero for 14 days.

## Considered options

- **Per-position rights** (a worker may not archive its parent) — rejected: the human is the authority and an agent that is allowed to ask for a command is allowed to run it; the journal makes it auditable.
- **A confirmation flag on destructive commands** — rejected: noise for an agent, no protection against a determined one; the journal is the trace.
- **One socket route per verb** (status quo) — rejected: 37 routes could not follow 181 host members.

## Consequences

- An agent can archive, delete or re-parent another agent's workspace; the call journal is how Lucas sees what was done in his name.
- The CLI talks to the local host socket only (the app or the daemon, `fleetHost`); a remote CLI is out of scope.
