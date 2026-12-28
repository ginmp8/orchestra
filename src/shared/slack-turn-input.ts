// #1232 — what in a turn's input is a Slack request, and what a person typed beside it. Pure.

import { isWakeOrder } from './bus-wake.ts';
import { recognizeFormattedPeerMessage } from './peer-messages.ts';

/** `text` without its block `part` (alone, or set off by blank lines: a merged turn, a `!bash` output ahead of it); null when it has none. */
export function cutBlock(text: string, part: string): string | null {
  if (!part) return null;
  for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + 1)) {
    const before = text.slice(0, i);
    const after = text.slice(i + part.length);
    if ((!before.trim() || before.endsWith('\n\n')) && (!after.trim() || after.startsWith('\n\n'))) return before + after;
  }
  return null;
}

/** What is left of one message once every known request is cut out of it, when a person typed it: '' for Slack's own requests and for
 *  Orchestra's machine messages (a wake order, another agent's message). */
export function typedBeside(text: string, prompts: readonly string[]): string {
  let left = text;
  for (const p of prompts) left = cutBlock(left, p) ?? left;
  left = left.trim();
  return !left || isWakeOrder(left) || recognizeFormattedPeerMessage(left) || left.startsWith('<task-notification>') ? '' : left;
}
