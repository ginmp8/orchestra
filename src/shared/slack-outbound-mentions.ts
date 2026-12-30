// `@Name` in a message the bot posts → `<@ID>`, for a person of the target thread. Pure; works on the FINAL mrkdwn
// (`slackMrkdwnFrom`'s output), where code is ``` / ` and every link or existing mention is a `<…>` token.

import { slackNamesOf, type SlackDirectoryUser } from './slack-listening.ts';

export interface LinkedMentions {
  text: string;
  /** The `@word`s left as plain text that no single person of the thread answers to. */
  unresolved: string[];
}

/** Never a mention, never a warning: Slack's broadcasts. */
const BROADCAST = /^(?:here|channel|everyone)$/i;
const WORD = /^\p{L}[\p{L}\p{M}\p{N}._'’-]*/u;
/** Where nothing is converted: inline code (CommonMark's run rule, never across a blank line), `<…>`, URLs, `domain/path`. */
const PROTECTED = /(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])+?(?<!`)\1(?!`)|<[^<>\n]*>|(?:https?:\/\/|mailto:|www\.)[^\s<>]+|[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+\/[^\s<>]*/gu;

/** What opens or closes a code block, past a quote or list marker. */
const FENCE = /^\s*(?:(?:>|•|\d{1,3}[.)])\s*)*(`{3,}|~{3,})(.*)$/;
const LIST_ITEM = /^\s*(?:•|\d{1,3}[.)])\s/;

/** The text cut in runs of code blocks (fenced or indented) and prose. */
function blocks(text: string): { code: boolean; text: string }[] {
  const out: { code: boolean; text: string }[] = [];
  let fence = '';
  let blank = true;
  let indented = false;
  let list = false;
  for (const line of text.split('\n')) {
    let code = !!fence;
    const m = FENCE.exec(line);
    if (fence) {
      if (m && m[1].startsWith(fence) && !m[2].trim()) fence = '';
    } else if (m && !(m[1][0] === '`' && m[2].includes('`'))) {
      fence = m[1];
      code = true;
    } else if (/^(?: {4}|\t)/.test(line)) {
      // An indented block cannot interrupt a paragraph, and under a list item it is the item's own text.
      indented = indented || (blank && !list);
      code = indented;
    } else if (line.trim()) {
      indented = false;
      list = LIST_ITEM.test(line);
    }
    blank = !line.trim();
    const last = out[out.length - 1];
    if (last && last.code === code) last.text += `\n${line}`;
    else out.push({ code, text: line });
  }
  return out;
}

/** May the `@` at `i` start a mention? Not inside an address or a handle (`a@b`, `john.@x`). */
const opens = (s: string, i: number): boolean => !/[\p{L}\p{M}\p{N}][._%+-]*$|@$/u.test(s.slice(Math.max(0, i - 8), i));

/** Does a name end at `j`? Not inside a longer word, an address (`@bob.example`) or a package (`@types/node`). */
const ends = (s: string, j: number): boolean => !/^(?:[\p{L}\p{M}\p{N}@]|[._-][\p{L}\p{N}]|\/[\p{L}\p{N}])/u.test(s.slice(j, j + 2));

/** Is there anything to resolve? Spares the thread read for a message with no `@`. */
export const mayHoldMention = (text: string): boolean => linkSlackMentions(text, []).unresolved.length > 0;

export function linkSlackMentions(mrkdwn: string, people: readonly SlackDirectoryUser[]): LinkedMentions {
  /** lower-cased name → the ids that answer to it. */
  const names = new Map<string, Set<string>>();
  for (const u of people) {
    if (u.deleted) continue;
    for (const n of slackNamesOf(u)) {
      const k = n.toLowerCase();
      if (!BROADCAST.test(k)) names.set(k, (names.get(k) ?? new Set()).add(u.id));
    }
  }
  const longest = [...names.keys()].sort((a, b) => b.length - a.length);
  const unresolved = new Set<string>();

  function prose(s: string): string {
    let out = '';
    let at = 0;
    for (let i = s.indexOf('@'); i >= 0; i = s.indexOf('@', i + 1)) {
      if (i < at || !opens(s, i)) continue;
      const hit = longest.find((n) => s.slice(i + 1, i + 1 + n.length).toLowerCase() === n && ends(s, i + 1 + n.length));
      const ids = hit ? [...names.get(hit)!] : [];
      if (hit && ids.length === 1) {
        let end = i + 1 + hit.length;
        // `@Name (U1)` is how the agent is shown a person: the id is not repeated beside the mention.
        if (s.startsWith(` (${ids[0]})`, end)) end += ids[0].length + 3;
        out += `${s.slice(at, i)}<@${ids[0]}>`;
        at = end;
        continue;
      }
      const word = hit ? s.slice(i + 1, i + 1 + hit.length) : WORD.exec(s.slice(i + 1))?.[0].replace(/[._'’-]+$/, '');
      if (word && !BROADCAST.test(word) && ends(s, i + 1 + word.length)) unresolved.add(`@${word}`);
    }
    return out + s.slice(at);
  }

  function inline(s: string): string {
    let out = '';
    let at = 0;
    // `prose` sees one character of context on each side through the protected span's own edges.
    for (const m of s.matchAll(PROTECTED)) {
      out += prose(s.slice(at, m.index)) + m[0];
      at = m.index + m[0].length;
    }
    return out + prose(s.slice(at));
  }

  const text = blocks(mrkdwn)
    .map((b) => (b.code ? b.text : inline(b.text)))
    .join('\n');
  return { text, unresolved: [...unresolved] };
}

/** What `orchestra slack reply` / `edit` print about the names left as text. */
export function unresolvedMentionWarning(unresolved: readonly string[], fix: string): string {
  return `warning: ${unresolved.join(', ')} not turned into a mention (no single person of that name takes part in this thread): posted as plain text, nobody was notified. To notify someone write <@THEIR_SLACK_ID> (U…) — ${fix}`;
}
