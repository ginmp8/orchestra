# « T'attend » — human waits (#1135, spec #1134)

What waits for the human, listed at the top of the sidebar. A wait is its **own record**, never the workspace's `waiting` status (reset at
boot, cleared by reading, acted on by the Veille / Congé / liveness): the Veille ignores it, and a restart keeps it.

## Flow

1. **The session tells its turns** — `setTurnWatcher` (`src/main/agent-sdk.ts`): `humanWrote` comes from `noteHumanAnswer` (any
   `origin === 'human'` send: composer, phone, Slack, a person's CLI `agent send`; and a prompt parked for a usage limit, `queuePrompt`).
   Not an answer: what an agent's call sends (`call-author.ts` — the mark holds only while the call runs, so a sidecar started by an agent
   does not inherit it) and a built-in command (`isLocalCommand`: `/compact`, `/context`, `/usage`…, whose turn is neither announced nor
   judged). `turnStarted` = a queued turn or a CLI-started one, main thread only; `turnEnded` = a clean, non-empty `result` only.
2. **The judge host** (`src/main/wait-judge-host.ts` `startWaitJudgeHost`, started by `startHostServices`): a human message drops pending
   verdicts, ends the wait in words (`answered`) and is remembered **in memory only** for the next judgement; « rien à faire » drops a
   verdict still being computed, and what was not yet judged. A turn end is judged unless the human's answer is already queued behind it. A message no verdict was
   applied to (a queued machine turn began first) is kept in memory and read by the next judgement (`<earlier_agent_message>`).
   « attend » opens or keeps the `words` wait, « terminé » ends it (`termine`).
3. **The one call** — `judgeTurnEnd` (`src/main/wait-judge.ts`): eligibility `judgeable` (switch on, live local agent, no live
   parent, not excluded), 3 calls at a time, `claude -p` on the workspace's account (`applyAccountEnv`), no tools, no
   settings, no session, cwd `<home>/wait-judge`, 60 s. A verdict asked before the human wrote or a newer turn began is dropped. A failure
   is one log line.
4. **The store** — `src/main/human-waits.ts`: `openHumanWait` (one per workspace and kind, the age is kept), `settleHumanWait(id, how)`,
   `onHumanWaitsChange` (in-daemon), and the whole open set pushed to every client (`human-waits:update`). Persisted in `store.json`
   (`humanWaits`). Archive / delete end them (`workspaces.ts`); `reconcileHumanWaits` sweeps at boot.

Pure rules: `src/shared/human-waits.ts` (the record, age text, ordering), `src/shared/wait-judge.ts` (instruction, schema, argv, the two
messages framed as data, output parsing).

## Surfaces

- App: `src/renderer/components/WaitingSection.tsx` (oldest first, five then « Voir les N autres », « pas sûr », ✓ = « rien à faire »,
  absent when empty; rendered above `.ws-list`, so it never scrolls away, its own rows scroll past 40vh), `WaitJudgeSettings.tsx` (sidebar header hourglass), the row popover's eye (`JudgingToggle` in `Sidebar.tsx`).
- CLI: `orchestra wait list|settle`, `orchestra settings wait-judge|set-wait-judge` (key `wait-judge.enabled`, **off** by default),
  `orchestra workspace exclude-judging <target> [--excluded=false]`.

## Tests

`src/main/human-waits-criteria.test.ts` (runs `human-waits.real-host.rig.ts`: real session queue, CLI, hooks socket; only the SDK `query`
and the judge's `claude` are fake). `pnpm run test:human-waits` — the built app with the real `claude` on a local fake API.

## The other kinds (#1136)

Formal questions, permission requests, gates to the human and stopped turns are records of the same store, each with its own lifecycle.

| Piece | Where |
|---|---|
| Pure projection: ids (8 hex of the source's key, so `wait settle` takes what `wait list` prints), the line of each kind, no words row for a turn that asked a formal question | `shared/human-waits-projection.ts` |
| Level-triggered sync (`syncHumanWaits`): opens what is missing, settles what is no longer asked, keeps a parked request across a restart; turn hooks (`noteTurnStarted` / `Resumed` / `Stopped`); the `openHumanWaitCount` mirror (the row's En attente glyph, `withWaitGlyph`) | `main/human-wait-sources.ts` |
| Production wiring (SDK asks, parked requests, bus gates, the turn-error `stopped` port), started before the hooks socket | `main/human-wait-host.ts` |
| The judge skips the turn that asked a formal question (`askedFormalQuestionThisTurn`) | `main/wait-judge-host.ts` |
| Real-flow rig (only the SDK `query` and the judge's `claude` are fake), run by `main/human-wait-kinds-criteria.test.ts`; built app: `scripts/e2e-human-wait-kinds.mjs` | `scripts/human-wait-kinds.rig.ts` |

- A formal-question turn's mark is cleared at its end (`noteTurnOver`), not at the next start. Elicitations and user dialogs are written to
  `parked-requests.json` as `elicitation:<id>` / `user-dialog:<id>`, so their row survives a restart.
- A usage limit that resumes by itself opens no `stopped` row, nor does the app's own stop (`appStop` on `noteTurnError`), except the one `failFirstTurn` makes after a refused opening task; a member with a live parent opens none for its stops
  (its formal questions and permissions do).
- « rien à faire » on a request still open is remembered in memory only: a daemon restart lists it again.
- A bus that cannot be read keeps the gate rows (unknown is not answered).
- Reading a workspace (desktop, phone) clears the unread bell and ends no wait (`main/mark-seen.ts`).

## The judging model and the judge's errors (#1137)

| Piece | Where |
|---|---|
| Accepted models (the switcher's ids + `haiku` / `sonnet` / `opus` / `fable`), the default, the refusal text | `src/shared/wait-judge-model.ts` |
| Host setting `waitJudgeModel` / `setWaitJudgeModel` (refuses an unknown model); key `wait-judge.model` | `src/main/wait-judge-model-setting.ts`; select `WaitJudgeModelSelect.tsx`, inside the « T'attend » dialog |
| Read at EACH call, so the next turn end uses it | `judgeTurnEnd` (`src/main/wait-judge.ts`) |
| « Il m'attendait »: `markMissedWait`, `orchestra wait missed <ws>`, the hourglass of a row with no wait | `src/main/wait-miss.ts`, `MissedWaitButton` in `Sidebar.tsx` |
| The figures (judged, opened, unsure, missed, missed not on the model, « rien à faire », failed; per day and model) | `src/shared/wait-figures.ts`; `recordWaitFigure` (`src/main/feature-store.ts`, table `judge_figures`); printed under « T'attend » by `orchestra feature report`, totals then one line per model |
| Where each is counted | judged / unsure / failed: `recordJudgeCall` in `judgeTurnEnd`; opened / « rien à faire »: `onHumanWaitsChange` (`src/main/wait-figures.ts`) |

- « Il m'attendait » counts one miss per turn (`lastTurnEndAt`, stamped by `stampTurnEnd` on every `result` but a built-in command’s; `missCountedTurn`). It is the model's `missed` only for a turn it read and called finished (`missableTurn`); judging off, excluded, live parent, a stopped turn, a failed call or a turn it had listed: `missed-not-model`, in the totals only.
- `markMissedWait` waits for a judgement under way (`judgementOf`, `wait-judge-host.ts`): it has missed nothing yet and would close the wait.
- Waits and misses are counted under the model that judged them (`judgedModel`).
- `opened` and `nothing-to-do` count only waits in words the JUDGE opened: one opened by « il m'attendait » (`missedWaitId`) is neither, even after a later « attend » updates it.
- A figure row is `day, figure, model, n` — never a line, a message or a workspace.
- Tests: `src/main/wait-judge-figures-criteria.test.ts` (runs `wait-judge-figures.real-host.rig.ts`), `wait-figures-store.test.ts`; built app `pnpm run test:wait-judge`.
