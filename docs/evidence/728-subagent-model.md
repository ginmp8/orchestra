# #728 — can a fanout member's subagent be held to the run's model? (measured 2026-11-30, Claude Code 2.1.332)

Real sessions, throwaway cwd, session model `claude-haiku-5-5` (cheap) standing for "the run's model"; the prompt asks for ONE Agent call (`subagent_type: general-purpose`, `model: "opus"`, prompt "Reply with the single word ok."). Command (env unset of the CLAUDE_CODE_* parent-session vars):

    claude -p "<prompt>" --model claude-haiku-5-5 --allowedTools Agent --output-format stream-json --verbose --no-session-persistence [<arm>]

Observed = `message.model` of the rows with `parent_tool_use_id` (the subagent's) and `modelUsage` of the result. Counted by `scripts/fanout-model-trace.mjs --model claude-haiku-5-5 <file>`.

| arm | subagent rows ran on | `modelUsage` | off-model rows |
|---|---|---|---|
| control (nothing) | `claude-opus-5-5` | haiku + opus | 1 |
| (a) `CLAUDE_CODE_SUBAGENT_MODEL=claude-haiku-5-5` (env) | `claude-opus-5-5` — **does NOT override an explicit `model`** | haiku + opus | 1 |
| (b) `--settings '{"availableModels":["claude-haiku-5-5"]}'` | `claude-haiku-5-5` — **works** (no refusal: the call runs on the session model) | haiku | 0 |
| (b') same, as the cwd's `.claude/settings.local.json` (where Orchestra installs it) | `claude-haiku-5-5` | haiku | 0 |
| control of (b') (file removed) | `claude-opus-5-5` | haiku + opus | 1 |

Verdict: (a) refuted — not used. (b) holds — wired as the SECOND layer for a member whose model is known (`settings.local.json` `availableModels: [<model>]`). The PreToolUse hook stays the sure layer (it also covers a member with no pinned model, where no list can be written, and it journals).
Caveats: one run per arm; the control reproduces the opus subagent each time, so the instrument can fail. `availableModels` also bounds a live `/model` switch of the member (it can only pick its own model).

## The hook payload and the alias / full-id pair (measured 2026-12-23, Claude Code 2.1.355)

PreToolUse payload of an `Agent` call, top-level keys in order: `session_id`, `transcript_path`, `cwd`, `prompt_id`, `permission_mode`, `effort`, **`model`** (the SESSION's full id), `context_window`, `hook_event_name`, `tool_name`, `tool_input` (`model` only when the agent passed one, as typed), `tool_use_id`. The first guard read the first `"model"` key, i.e. the session's: it refused every call of a member recorded as an alias (`sonnet` vs `claude-sonnet-5-5`), then passed every call, `opus` included, once members were recorded as `claude-sonnet-5-6`.

| `availableModels` | session | `model` asked | subagent ran on |
|---|---|---|---|
| `sonnet` | `sonnet` | `sonnet` / none / `opus` | `claude-sonnet-5-6` (the session's) |
| `claude-sonnet-5-6` | `claude-sonnet-5-6` | `sonnet` / `opus` | `claude-sonnet-5-6` |
| `claude-sonnet-5-5` | `claude-sonnet-5-5` | `sonnet` / `opus` | `claude-sonnet-5-5` |
| none | `claude-sonnet-5-5` | `sonnet` | `claude-sonnet-5-5` (the family alias follows the session) |
| none (control) | `sonnet` | `opus` | `claude-opus-5-6` |
| `sonnet` | `sonnet` | `claude-sonnet-5-6` | no subagent: `InputValidationError`, `model` only takes `sonnet`, `opus`, `haiku`, `fable` |

One run per arm, `claude -p` with a throwaway cwd; the control shows the instrument can see another model.
