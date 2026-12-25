// Slack's mrkdwn → the markdown the Agent view renders (the écoute's turn). Pure.

const unescape = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** Markdown's own signs in a person's words stay signs. `&lt;` and co are left: markdown decodes them. */
const literal = (s: string): string => s.replace(/[\\`*_~[\]<>#|]/g, '\\$&');

/** A longer run of backticks than any inside, so the code cannot close itself. */
const ticks = (code: string): string => '`'.repeat(Math.max(3, ...(code.match(/`+/g) ?? []).map((r) => r.length + 1)));

/** `<…>`: a link, a person, a channel, a group, a date. */
function reference(body: string): string {
  const bar = body.indexOf('|');
  const [target, label] = bar < 0 ? [body, ''] : [body.slice(0, bar), body.slice(bar + 1)];
  if (/^(?:https?:\/\/|mailto:|tel:)/i.test(target)) return `[${literal(label || target.replace(/^(?:mailto|tel):/i, ''))}](<${target.replace(/[<>\\\s]/g, encodeURIComponent)}>)`;
  const name = literal(label || target.slice(1).replace(/^(?:subteam|date)\^/, ''));
  if (target.startsWith('@')) return `**@${name.replace(/^@/, '')}**`;
  if (target.startsWith('#')) return `**#${name}**`;
  if (target.startsWith('!')) return target.startsWith('!date^') ? name : `**@${name.replace(/^@/, '')}**`;
  return literal(`<${body}>`);
}

const TOKEN = /`([^`\n]+)`|<([^<>\n]+)>|(?<![\p{L}\p{N}])([*_~])(?=\S)([^\n]*?\S)\3(?![\p{L}\p{N}])/gu;
const MARK: Record<string, string> = { '*': '**', _: '*', '~': '~~' };

function inline(text: string): string {
  let out = '';
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    out += literal(text.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[1] !== undefined) {
      out += `\`${unescape(m[1])}\``;
    } else if (m[2] !== undefined) out += reference(m[2]);
    else out += `${MARK[m[3]]}${inline(m[4])}${MARK[m[3]]}`;
  }
  return out + literal(text.slice(at));
}

type Kind = 'item' | 'quote' | 'text' | 'blank';

function line(raw: string): { kind: Kind; md: string } {
  if (!raw.trim()) return { kind: 'blank', md: '' };
  const item = /^(\s*)([•◦▪‣⁃–-]|\d{1,3}[.)])\s+(.*)$/.exec(raw);
  if (item) {
    const depth = Math.floor(item[1].replace(/\t/g, '    ').length / 4);
    return { kind: 'item', md: `${'    '.repeat(depth)}${/\d/.test(item[2]) ? item[2] : '-'} ${inline(item[3])}` };
  }
  const quote = /^\s*(?:&gt;|>)\s?(.*)$/.exec(raw);
  if (quote) return { kind: 'quote', md: `> ${inline(quote[1])}` };
  return { kind: 'text', md: inline(raw.trim()).replace(/^([+=-])/, '\\$1') };
}

/** Messages kept from before `slackTextOf`: Slack's one-line version still shows where a list item or a paragraph began. */
const unflatten = (text: string): string => (text.includes('\n') ? text : text.replace(/ +(?=• )/g, '\n').replace(/(\S) {2,}(?=\S)/g, '$1\n\n'));

export function slackToMarkdown(text: string): string {
  return unflatten(text)
    .split(/(```[\s\S]*?```)/)
    .map((part, i) => {
      if (i % 2) {
        const code = unescape(part.slice(3, -3)).replace(/^\n|\n$/g, '');
        const f = ticks(code);
        return `${f}\n${code}\n${f}`;
      }
      const out: string[] = [];
      let last: Kind = 'blank';
      for (const l of part.split('\n').map(line)) {
        // Without a blank line markdown folds the next line into the item or the quote.
        if (l.kind !== last && last !== 'blank' && l.kind !== 'blank') out.push('');
        out.push(l.md);
        last = l.kind;
      }
      return out.join('\n').trim();
    })
    .filter(Boolean)
    .join('\n\n');
}
