#!/usr/bin/env node
// PreToolUse hook (.claude/settings.json): refuses a mutant rig run in an agent session — CI runs them nightly and after each release. Measured on the #349 run: up to 45% of an implementer's time.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const REFUSAL = `Mutant rig refused in an agent session: GitHub runs them nightly and after each release.
Locally run only the dry check: <the same script> --check-anchors
Do not wait for a mutant result: go on with your ticket. MUTANTS=1 in front of the command runs it, only when the human asked for that run.`;

// A run is a COMMAND (start of a segment, behind env assignments and wrappers), never a mention: a PR body, a grep or an edit names these files all the time.
const START = String.raw`(?:^|[;&|({\n]|\b(?:then|do|else)\s)\s*((?:[A-Za-z_]\w*=\S*\s+)*)(?:(?:timeout(?:\s+-\S+)*\s+\S+|nohup|time|env|setsid|nice(?:\s+-n\s*\S+)?)\s+)*((?:[A-Za-z_]\w*=\S*\s+)*)`;
const SCRIPT = String.raw`(?:(?:node|python3?|bash|sh)(?:\s+-[^\s;&|]+)*\s+)?\S*(?:mutants[\w.-]*\.(?:mjs|py|sh)|role-guard[\w-]*\.matrix\.ts)`;
const PNPM = String.raw`(?:pnpm|npm|yarn)(?:\s+-\S+)*(?:\s+run)?(?:\s+-\S+)*\s+test:(?:\S*mutants|role-guard-matrix)\S*`;
const RUN = new RegExp(`${START}(?:${SCRIPT}|${PNPM})(?=[\\s;&|)]|$)([^;&|\\n]*)`, 'g');

export function refusesMutantRun(command) {
  const code = command
    .replace(/\\\n/g, ' ')
    .replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\n|$)/g, ' $3') // heredoc bodies are text
    .replace(/'[^']*\s[^']*'|"(?:\\.|[^"\\])*\s(?:\\.|[^"\\])*"/g, "''"); // so are quoted sentences
  for (const [, before, after, args] of code.matchAll(RUN)) {
    if (/\bMUTANTS=1\b/.test(before + after) || /(^|\s)--(check-anchors|help)\b/.test(args)) continue;
    return true;
  }
  return false;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let command = '';
  try { command = String(JSON.parse(readFileSync(0, 'utf8')).tool_input?.command ?? ''); } catch { /* unreadable input: let the call through */ }
  if (refusesMutantRun(command)) {
    console.error(REFUSAL);
    process.exit(2);
  }
}
