// What a Slack message says, line breaks included. Slack fills `text` itself when a bot posts blocks only, and flattens it to ONE line:
// the lines and lists are in `blocks`. Pure; output is Slack's own mrkdwn (`*b*`, `_i_`, `<url|label>`, `• item`).

type Node = Record<string, unknown>;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const nodes = (v: unknown): Node[] => (Array.isArray(v) ? v.filter((x): x is Node => !!x && typeof x === 'object') : []);
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** One inline element of a `rich_text` block. */
function inline(e: Node): string {
  switch (e.type) {
    case 'text': return styled(esc(str(e.text)), e.style);
    case 'link': return styled(str(e.text) ? `<${esc(str(e.url))}|${esc(str(e.text))}>` : `<${esc(str(e.url))}>`, e.style);
    case 'user': return `<@${str(e.user_id)}>`;
    case 'channel': return `<#${str(e.channel_id)}>`;
    case 'usergroup': return `<!subteam^${str(e.usergroup_id)}>`;
    case 'broadcast': return `<!${str(e.range)}>`;
    case 'emoji': return `:${str(e.name)}:`;
    default: return esc(str(e.text) || str(e.fallback));
  }
}

/** The markers hug the words: Slack styles « word » and its trailing space together. */
function styled(text: string, style: unknown): string {
  const s = (style ?? {}) as { bold?: unknown; italic?: unknown; strike?: unknown; code?: unknown };
  const marks = s.code ? '`' : `${s.bold ? '*' : ''}${s.italic ? '_' : ''}${s.strike ? '~' : ''}`;
  if (!marks) return text;
  const close = [...marks].reverse().join('');
  return text.split('\n').map((l) => l.replace(/^(\s*)(.*?)(\s*)$/, (all, a: string, body: string, b: string) => (body ? `${a}${marks}${body}${close}${b}` : all))).join('\n');
}

function richPart(e: Node): string {
  const words = nodes(e.elements).map((x) => (x.type === 'rich_text_section' ? richPart(x) : inline(x)));
  if (e.type === 'rich_text_list') {
    const pad = '    '.repeat(Number(e.indent) || 0);
    return words.map((w, i) => `${pad}${e.style === 'ordered' ? `${(Number(e.offset) || 0) + i + 1}.` : '•'} ${w.trim()}`).join('\n');
  }
  if (e.type === 'rich_text_preformatted') return `\`\`\`\n${words.join('')}\n\`\`\``;
  if (e.type === 'rich_text_quote') return words.join('').split('\n').map((l) => `&gt; ${l}`).join('\n');
  return words.join('').replace(/\n+$/, '');
}

const textObject = (t: unknown): string => {
  const o = (t ?? {}) as Node;
  return o.type === 'plain_text' ? esc(str(o.text)) : str(o.text);
};

function blockText(b: Node): string {
  if (b.type === 'rich_text') return nodes(b.elements).map(richPart).filter(Boolean).join('\n');
  if (b.type === 'section') return [textObject(b.text), ...nodes(b.fields).map(textObject)].filter(Boolean).join('\n');
  if (b.type === 'header') return `*${textObject(b.text)}*`;
  if (b.type === 'context') return nodes(b.elements).map(textObject).filter(Boolean).join(' ');
  if (b.type === 'markdown') return str(b.text);
  return '';
}

/** Letters and digits only: what both writings of one message share, whatever the spaces and markers. */
const letters = (s: string): string => s.replace(/&(?:amp|lt|gt);|[^\p{L}\p{N}]+/gu, '');

/** The message's words. The blocks win only over a one-line `text` they hold in full, so nothing Slack said can be lost. */
export function slackTextOf(msg: unknown): string {
  const m = (msg ?? {}) as Node;
  const text = str(m.text);
  if (!text.trim() || text.includes('\n')) return text;
  const said = nodes(m.blocks).map(blockText).filter((s) => s.trim()).join('\n\n');
  return said.includes('\n') && letters(said).includes(letters(text)) ? said : text;
}
