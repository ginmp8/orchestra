// #728 — a member of a fanout run (the Boucle) runs its subagents on the run's model only. PreToolUse hook on the Agent/Task tool: a `tool_input.model` that is not the member's model is DENIED
// (exit 2 + stderr: the agent retries without it) and journaled (`subagent-model-refused`, via `orchestra fanout subagent-model-refused`). Pure bash + grep/sed/awk, no jq. INERT without `.orchestra/subagent-model`.
// TRAP: the payload also has a TOP-LEVEL `model` (the session's full id), before `tool_input`: the two are read by path, never by "first key" (docs/evidence/728-subagent-model.md).
// Lives in shared/ so the test runs THIS string through bash (like role-guard.ts). Measured on CLI 2.1.332 (docs/evidence/728-subagent-model.md): `CLAUDE_CODE_SUBAGENT_MODEL` does NOT override an explicit `model`;
// `availableModels: [<model>]` DOES (the subagent silently runs on the session model) — the second layer, `subagentAvailableModels`.

/** `.orchestra/subagent-model`: one line, the model the run's members run on (the member's own `model`); an EMPTY line = no pin recorded (any explicit subagent model is refused). Absent ⇒ the guard is inert. */
export const SUBAGENT_MODEL_FILE = 'subagent-model';

/** The tools whose `model` parameter picks the subagent's model (`Task` is the pre-rename name of `Agent`). */
export const SUBAGENT_MODEL_MATCHER = 'Agent|Task';

/** The INSTALLED command. NO `|| true`: it turns the script's exit 2 into 0 and the deny never lands (#446). */
export const HOOK_SUBAGENT_MODEL_CMD = 'f="${ORCHESTRA_WORKTREE:-.}/.orchestra/subagent-model-guard.sh"; [ -f "$f" ] || exit 0; bash "$f"';

/** The `availableModels` setting of a loop member's `settings.local.json` (second layer), or undefined when its model is unknown. */
export const subagentAvailableModels = (model: string | undefined | null): string[] | undefined => (model && model.trim() ? [model.trim()] : undefined);

/** The sentinel's content for a member whose model is `model` (empty line = unpinned). */
export const subagentModelSentinel = (model: string | undefined | null): string => `${(model ?? '').trim()}\n`;

/** What a workspace gets (#728): ONLY a member of a run the loop leads carries the hook, its sentinel and the `availableModels` layer; any other workspace gets none of them (and has them evicted). */
export function subagentModelWiring(loopRun: boolean, model: string | undefined | null): { hook: boolean; sentinel: string | null; availableModels: string[] | undefined } {
  return loopRun ? { hook: true, sentinel: subagentModelSentinel(model), availableModels: subagentAvailableModels(model) } : { hook: false, sentinel: null, availableModels: undefined };
}

export const SUBAGENT_MODEL_GUARD_SCRIPT = `#!/usr/bin/env bash
# Auto-installed by orchestra (#728): a member of a fanout run starts its subagents on the run's model only.
# Denies an Agent/Task call whose tool_input.model is another model than the one in .orchestra/subagent-model. Inert without that file.
d="\${ORCHESTRA_WORKTREE:-.}/.orchestra"
[ -f "\$d/subagent-model" ] || exit 0
# three lines: tool_name, tool_input.model, and the top-level model (the SESSION's, a full id). Read by path: escapes are blanked first, so a quoted key inside the prompt is never a token.
mapfile -t f < <(tr '\\n' ' ' | LC_ALL=C sed -E 's/\\\\./_/g' | LC_ALL=C grep -o -E '"[^"]*"|[][{}:,]' | LC_ALL=C awk '
  /^"/ { s = substr(\$0, 2, length(\$0) - 2)
         if (prev != ":") key = s
         else if (depth == 1 && at[1] == "tool_name") tool = s
         else if (depth == 1 && at[1] == "model") session = s
         else if (depth == 2 && at[1] == "tool_input" && at[2] == "model") asked = s
         prev = "s"; next }
  \$0 == "{" || \$0 == "[" { depth++ }
  \$0 == "}" || \$0 == "]" { depth-- }
  \$0 == ":" { at[depth] = key }
  { prev = \$0 }
  END { print tool; print asked; print session }')
case "\${f[0]:-}" in Agent|Task) ;; *) exit 0 ;; esac
asked="\${f[1]:-}"
[ -n "\$asked" ] || exit 0
[ "\$asked" = "inherit" ] && exit 0
allowed="\$(head -n 1 "\$d/subagent-model" | tr -d '[:space:]')"
# a context suffix (\`[1m]\`) is the same model; the family is what an alias names
family() { case "\$1" in opus|claude-opus-*) echo opus ;; sonnet|claude-sonnet-*) echo sonnet ;; haiku|claude-haiku-*) echo haiku ;; fable|claude-fable-*) echo fable ;; esac; }
a="\${asked%%\\[*}"; m="\${allowed%%\\[*}"; session="\${f[2]:-}"; session="\${session%%\\[*}"
[ "\$a" = "\$m" ] && exit 0
fam="\$(family "\$m")"
if [ -n "\$fam" ] && [ "\$(family "\$a")" = "\$fam" ]; then
  [ "\$a" = "\$fam" ] && exit 0 # the alias of a member recorded as a full id
  # a full id for a member recorded as an alias: the alias is the version the session runs (when the session is of that family)
  if [ "\$m" = "\$fam" ]; then [ "\$(family "\$session")" != "\$fam" ] || [ "\$a" = "\$session" ] && exit 0; fi
fi
safe="\$(printf '%s' "\$asked" | tr -cd 'A-Za-z0-9._:[]/-' | cut -c1-80)"
if command -v orchestra >/dev/null 2>&1; then
  if command -v timeout >/dev/null 2>&1; then ORCHESTRA_FROM_HOOK=1 timeout 8 orchestra fanout subagent-model-refused --asked "\$safe" --allowed "\$allowed" </dev/null >/dev/null 2>&1 || true
  else ORCHESTRA_FROM_HOOK=1 orchestra fanout subagent-model-refused --asked "\$safe" --allowed "\$allowed" </dev/null >/dev/null 2>&1 || true; fi
fi
if [ -n "\$allowed" ]; then why="a member of this run starts its subagents on its own model (\$allowed) only, and \\"\$safe\\" is not accepted as that model"
else why="no model is recorded for this member of the run, so no explicit subagent model is accepted (asked: \\"\$safe\\")"; fi
echo "[orchestra] BLOCKED: \$why. Call the Agent tool again WITHOUT the model parameter." >&2
exit 2
`;
