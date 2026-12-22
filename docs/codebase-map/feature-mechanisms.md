# Feature report — mécanisme firings and effects (#1048, spec #1044)

Each firing of the 11 mécanismes is one row (day, feature id, `source='host'`, effect, host) in the `firings` table of the feature store (`feature-report.md`); never a workspace id.

| File | Role |
|---|---|
| `src/shared/feature-effects.ts` | `MECHANISMS` (kind → catalogue id + rule) and the pure effect rules `observe` / `expire` |
| `src/main/feature-watch.ts` | the open windows, in memory; what the firing sites and observation points import (no store). No recorder installed = no-op |
| `src/main/feature-mechanisms.ts` | `recordFiring`, `mechanismFigures`, `startFeatureMechanisms` (host start: seeds « counted since », 5 s sweep) |
| `src/shared/feature-report.ts`, `src/cli/feature-cmd.ts` | a mécanisme row's `figures` (7 / 30 / 90 days, same grain as emplois) and its text lines; a filet shows firings only |
| `src/keeper/feature-firing.ts` | a keeper's filet firings (Docker 403, Admission hold) → `keepers/feature-firings.jsonl`, drained by the host |

Rules (window 10 min):

| Rule | Mécanismes | Had its effect when |
|---|---|---|
| `react` | Réveil, Relance | a turn starts after the firing, then a tool call |
| `active` | Vague endormie | a member starts a turn or calls a tool |
| `comeback` | Veille | session not live after the stop, then the next non-interrupted turn ends clean (no expiry) |
| `goes-on` | Reprise (usage-limit and memory Pause), quota-limit resume | a turn ends clean, or still runs at the window's end; a limit on the same workspace / account (memory: the run paused again) = no |
| `read` | Avis de fin de boucle | the parent acked it (no expiry) |
| `none` | the 4 filets de sécurité | never judged (`unknown`) |

Traps:
- The judged workspaces live in memory only: a host restart makes every pending firing `unknown` (`host` = `<pid>.<start ticks>`).
- Turn starts and tool calls come from the CLI's hooks (events spool); a turn's end from agent-sdk `emit`.
- An `error` row is an end only when no `turn-end` comes with it (`noteErrorRow`): a human's Stop emits both.
- A queued quota resume counts only while one of the handed-over prompt ids is still queued (« Send now » takes them).
- Arm (`armMechanism`) BEFORE the await that wakes, `fired()` / `drop()` after.
- A keeper started before this build counts nothing.

Tests: `src/main/feature-mechanisms.test.ts` (one per criterion) over `scripts/e2e-feature-mechanisms.mjs <arm>`.
