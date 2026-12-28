// Skills named in an owner's Slack request, inexactly and inside a sentence. The CLI only reads a slash command that OPENS a message and
// its Skill tool refuses a `disable-model-invocation` skill, so the host finds the names and puts the SKILL.md in the prompt (the owner's
// explicit invocation). Pure. The ONLY text ever scanned is the owner's own request: never thread context, a forward or a skill body.

import { REQUEST_HEADING } from './slack-thread-prompt.ts';

export type SkillSource = 'project' | 'user' | 'plugin' | 'builtin';

export interface SkillRef {
  /** The CLI's invocation name: `name`, or `plugin:name`. */
  name: string;
  source: SkillSource;
}

export interface SkillText {
  /** The skill's own directory (its « Base directory »). */
  dir: string;
  /** The file as on disk, frontmatter included. */
  body: string;
  pluginRoot?: string;
}

export type IgnoredWhy = 'word' | 'mention' | 'negated' | 'question';

export interface SkillRequests {
  /** In the order the request names them. `close` = the spelling was not the skill's own. */
  launch: { name: string; typed: string; close: boolean }[];
  ambiguous: { typed: string; candidates: string[] }[];
  /** `/x` tokens that name nothing here. */
  unknown: string[];
  /** A skill's name that was deliberately not launched. */
  ignored: { typed: string; name: string; why: IgnoredWhy }[];
}

// ---- words ----

const CONNECTORS = new Set([',', ';', '+', '&', '→', '->', '=>', '\n', 'puis', 'then', 'et', 'and', 'ensuite', 'après', 'apres', 'ça', 'ca', 'enfin', 'finally']);
const STRONG_CONNECTORS = new Set(['puis', 'then', 'ensuite', '→', '->', '=>']);
const CLAUSE_END = new Set(['.', '!', '?', ':', ',', ';', '\n']);
/** Words that mostly say HOW to work: a skill of that name needs `/`, « skill » or an explicit « puis ». */
const MODE_WORDS = new Set(['yolo', 'ultracode', 'ultrathink']);
const FILLERS = new Set(['stp', 'svp', 'please', 'merci', 'ok', 'go']);
const INVOKE_VERBS = new Set(['lance', 'lancer', 'relance', 'utilise', 'utiliser', 'invoque', 'exécute', 'execute', 'run', 're-run', 'rerun', 'use', 'invoke']);
/** A compound name (`to-tickets`) may also follow these. */
const DO_VERBS = new Set(['fais', 'faire', 'do']);
const AFTER_PREPOSITIONS = new Set(['sur', 'pour', 'on', 'for', 'avec', 'with']);
const NEGATIONS = new Set(['pas', 'sans', "don't", 'dont', 'not', 'no', 'never', 'jamais', 'without', 'avoid', 'évite', 'evite', 'skip']);
const QUESTION_LEADS = ["c'est quoi", 'c’est quoi', 'what is', "what's", 'what does', 'comment marche', 'how does', 'que fait', 'à quoi sert'];
const ARTICLES = new Set(['the', 'le', 'la', 'les', 'un', 'une', 'a', 'an']);
/** Before a name, these make it a thing being talked about: « the /ship skill », « dans /tmp ». */
const DETERMINERS = new Set([...ARTICLES, 'my', 'your', 'his', 'this', 'that', 'mon', 'ma', 'mes', 'ton', 'ta', 'tes', 'son', 'sa', 'ses', 'ce', 'cet', 'cette', 'of', 'de', 'du', 'des', 'from', 'in', 'into', 'dans']);
/** Just before a name (articles aside), these work ON the skill rather than with it. */
const EDIT_VERBS = new Set(['update', 'edit', 'remove', 'delete', 'modify', 'fix', 'read', 'improve', 'change', 'modifie', 'modifier', 'corrige', 'corriger', 'supprime', 'lis', 'améliore', 'ameliore']);

interface Tok {
  t: string;
  /** Lower-cased, apostrophes unified. */
  w: string;
}

/** The owner's words without what they only QUOTE: quoted lines, code, links, emoji. */
function ownWords(text: string): string {
  const lines: string[] = [];
  for (const line of text.replace(/```[\s\S]*?(```|$)/g, ' ').split('\n')) {
    if (/^\s*(&gt;|>){3}/.test(line)) break; // Slack's « >>> » quotes everything that follows
    if (/^\s*(&gt;|>)/.test(line)) continue;
    lines.push(line);
  }
  return lines
    .join('\n')
    .replace(/`[^`\n]*`/g, ' ~code ')
    .replace(/["“«]\s*[^"“”«»\n]*\S\s+\S[^"“”«»\n]*["”»]/g, ' ~quote ') // a quoted SENTENCE is a citation; one quoted word is a name
    .replace(/<[^<>\n]*>|https?:\/\/\S+/g, ' #0 ') // a link or a mention is a reference, never a name
    .replace(/(?<![\w/]):[a-z0-9_+-]+:(?!\w)/gi, ' ')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function tokenize(text: string): Tok[] {
  const out: Tok[] = [];
  const push = (t: string): void => void out.push({ t, w: t.toLowerCase().replace(/’/g, "'") });
  for (const chunk of ownWords(text).replace(/(->|=>|[,;+→&]|\n)/g, ' $1 ').split(/[^\S\n]+|(\n)/)) {
    if (!chunk) continue;
    if (chunk === '\n' || CONNECTORS.has(chunk)) {
      push(chunk);
      continue;
    }
    const m = /^([("'«“*_~[{]*)(.*?)([.!?:…)\]}"'»”*_~]*)$/u.exec(chunk)!;
    if (m[2]) push(m[2]);
    const end = m[3].replace(/[^.!?:…]/g, '');
    if (end) push(end.includes('?') ? '?' : end[0] === '…' ? '.' : end[0]);
  }
  return out;
}

const isRef = (w: string): boolean => /^#\d+$/.test(w) || /^[a-z]{2,6}-\d+$/.test(w);

// ---- names ----

const baseOf = (name: string): string => name.slice(name.indexOf(':') + 1);
/** Case, hyphens and plural `s` aside: `to-ticket` = `to_tickets` = `totickets`. */
const keyOf = (s: string): string => s.toLowerCase().split(/[-_]/).map((p) => (p.length > 3 ? p.replace(/s$/, '') : p)).join('');

function distance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

const RANK: Record<SkillSource, number> = { user: 0, project: 1, plugin: 2, builtin: 3 };

/** The CLI's own precedence on one shared name; two plugins stay two. */
function preferred(found: SkillRef[]): SkillRef[] {
  if (found.length < 2 || new Set(found.map((s) => baseOf(s.name).toLowerCase())).size > 1) return found;
  const best = Math.min(...found.map((s) => RANK[s.source]));
  return found.filter((s) => RANK[s.source] === best);
}

type Resolution = { kind: 'one'; skill: SkillRef; close: boolean } | { kind: 'many'; candidates: string[] } | null;
/** As written, separators aside: what an abbreviation must be the start of (`diagnosis` is not one of `diagnosing-bugs`). */
const joined = (s: string): string => s.toLowerCase().replace(/[-_]/g, '');

/** How loose a spelling may be: a bare word never matches by typo. */
type Looseness = 'exact' | 'abbrev' | 'typo';

function resolve(typed: string, skills: readonly SkillRef[], loose: Looseness): Resolution {
  const lower = typed.toLowerCase();
  const colon = lower.indexOf(':');
  const prefix = colon < 0 ? '' : lower.slice(0, colon);
  const word = lower.slice(colon + 1);
  const pool = prefix ? skills.filter((s) => s.name.toLowerCase().startsWith(`${prefix}:`) || keyOf(s.name.split(':')[0]) === keyOf(prefix)) : skills;
  const full = pool.filter((s) => s.name.toLowerCase() === lower);
  const answer = (found: SkillRef[], close: boolean): Resolution => {
    const kept = preferred(found);
    return kept.length === 1 ? { kind: 'one', skill: kept[0], close } : { kind: 'many', candidates: kept.map((s) => s.name) };
  };
  const base = pool.filter((s) => baseOf(s.name).toLowerCase() === word);
  if (base.length) return answer(base, false);
  if (full.length) return answer(full, false);
  const same = pool.filter((s) => keyOf(baseOf(s.name)) === keyOf(word));
  if (same.length) return answer(same, true);
  if (loose === 'exact') return null;
  const key = keyOf(word);
  const written = joined(word);
  const starting = written.length >= 4 ? pool.filter((s) => joined(baseOf(s.name)).startsWith(written)) : [];
  const long = starting.filter((s) => written.length >= joined(baseOf(s.name)).length * 0.6);
  if (long.length) return answer(long, true);
  if (loose === 'abbrev') return null;
  const max = key.length >= 8 ? 2 : key.length >= 4 ? 1 : 0;
  const near = pool.map((s) => ({ s, d: distance(key, keyOf(baseOf(s.name))) })).filter((x) => x.d <= max);
  if (near.length) {
    const best = Math.min(...near.map((x) => x.d));
    return answer(near.filter((x) => x.d === best).map((x) => x.s), true);
  }
  return starting.length > 1 ? answer(starting, true) : null;
}

// ---- finding ----

interface Hit {
  at: number;
  typed: string;
  res: Resolution;
  ignored?: IgnoredWhy;
}

/** What may follow a bare name for it to be an invocation and not a word of a sentence. */
function endsThere(toks: Tok[], i: number, skills: readonly SkillRef[]): boolean {
  const next = toks[i + 1]?.w;
  if (next === undefined || CLAUSE_END.has(next) || CONNECTORS.has(next) || MODE_WORDS.has(next) || FILLERS.has(next)) return true;
  return isRef(next) || next.startsWith('/') || AFTER_PREPOSITIONS.has(next) || (next.includes('-') && resolve(next, skills, 'exact') !== null);
}

/** `not` / `sans` … or « what is » just before, in the same clause. */
function framed(toks: Tok[], i: number): IgnoredWhy | undefined {
  const before: string[] = [];
  for (let k = i - 1; k >= 0 && before.length < 3 && !CLAUSE_END.has(toks[k].w); k--) before.unshift(toks[k].w);
  const said = before.join(' ');
  if (QUESTION_LEADS.some((q) => said.endsWith(q))) return 'question';
  return before.some((w) => NEGATIONS.has(w)) ? 'negated' : undefined;
}

/** « update the /ship skill », « I already have a /ship skill » : the name is the subject of the sentence, not an order. */
function spokenOf(toks: Tok[], first: number, last: number): boolean {
  let k = first - 1;
  const determined = DETERMINERS.has(toks[k]?.w ?? '');
  while (DETERMINERS.has(toks[k]?.w ?? '')) k--;
  if (EDIT_VERBS.has(toks[k]?.w ?? '')) return true;
  for (let j = first - 1; j >= 0 && j >= first - 3 && !CLAUSE_END.has(toks[j].w); j--) {
    if (INVOKE_VERBS.has(toks[j].w) || DO_VERBS.has(toks[j].w)) return false;
  }
  return determined || toks[last + 1]?.w === 'skill';
}

/** One entry per name: a skill installed twice is one skill. */
function unique(skills: readonly SkillRef[]): SkillRef[] {
  const byName = new Map<string, SkillRef>();
  for (const s of skills) {
    const had = byName.get(s.name);
    if (!had || RANK[s.source] < RANK[had.source]) byName.set(s.name, s);
  }
  return [...byName.values()];
}

export function findSkillRequests(text: string, available: readonly SkillRef[]): SkillRequests {
  const all = unique(available);
  // A built-in of the CLI (`status`, `config`, `help` …) is named with `/` only: as bare words these are plain talk.
  const skills = all.filter((s) => s.source !== 'builtin');
  const toks = tokenize(text);
  const hits = new Map<number, Hit>();
  const out: SkillRequests = { launch: [], ambiguous: [], unknown: [], ignored: [] };
  const nameable = (w: string): boolean => /^[\p{L}][\p{L}\p{N}_:-]*$/u.test(w);
  /** The whole request is names, connectors and references: each name is meant. */
  const onlyNames = toks.every(({ w }) => CONNECTORS.has(w) || w === '.' || w === '!' || isRef(w) || FILLERS.has(w) || MODE_WORDS.has(w) || (nameable(w) && resolve(w, skills, 'abbrev') !== null));

  // 1. what names a skill on its own: `/x`, `plugin:x`, « skill x », « lance x », a compound name where a command goes
  for (let i = 0; i < toks.length; i++) {
    const { t, w } = toks[i];
    if (w.startsWith('/')) {
      if (!/^\/[\p{L}\p{N}][\p{L}\p{N}_:-]*$/u.test(w)) continue; // a path
      const res = resolve(t.slice(1), all, 'typo');
      const ignored = framed(toks, i) ?? (spokenOf(toks, i, i) ? 'mention' : undefined);
      if (!res) {
        if (!MODE_WORDS.has(w.slice(1)) && !ignored) out.unknown.push(t);
        continue;
      }
      hits.set(i, { at: i, typed: t, res, ignored });
      continue;
    }
    if (!nameable(w)) continue;
    const prev = toks[i - 1]?.w;
    const next = toks[i + 1]?.w;
    const skillWordBefore = prev === 'skill';
    const skillWordAfter = next === 'skill';
    if (w.includes(':')) {
      const res = resolve(w, skills, 'exact');
      if (res) hits.set(i, { at: i, typed: t, res, ignored: framed(toks, i) });
      continue;
    }
    const exact = resolve(w, skills, 'exact');
    // « skill x » / « x skill » is an order only after a verb (« use the x skill »), or when the clause opens on it (« le skill x »)
    const ordered = (first: number): boolean => {
      let k = first - 1;
      while (ARTICLES.has(toks[k]?.w ?? '')) k--;
      const lead = toks[k]?.w;
      return lead === undefined || CLAUSE_END.has(lead) || CONNECTORS.has(lead) || INVOKE_VERBS.has(lead) || DO_VERBS.has(lead);
    };
    const compound = exact?.kind === 'one' ? baseOf(exact.skill.name).includes('-') : exact !== null && w.includes('-');
    const commandPlace = prev === undefined || CONNECTORS.has(prev) || CLAUSE_END.has(prev) || INVOKE_VERBS.has(prev) || DO_VERBS.has(prev);
    let meant: Resolution = null;
    if (skillWordBefore || skillWordAfter) {
      if (ordered(skillWordBefore ? i - 1 : i) && endsThere(toks, skillWordAfter ? i + 1 : i, skills)) meant = resolve(w, skills, 'abbrev');
    } else if (compound && commandPlace && endsThere(toks, i, skills)) meant = exact;
    else if (prev !== undefined && INVOKE_VERBS.has(prev) && endsThere(toks, i, skills)) meant = resolve(w, skills, 'abbrev');
    else if (onlyNames && !MODE_WORDS.has(w)) meant = resolve(w, skills, 'abbrev');
    if (!meant) continue;
    // « the x skill » : the article belongs to the sentence, the negation is before it
    const from = skillWordBefore ? i - 1 : prev !== undefined && ARTICLES.has(prev) ? i - 1 : i;
    hits.set(i, { at: i, typed: t, res: meant, ignored: framed(toks, from) });
  }

  // 2. a chain: « X puis y », « y, X » — a connector ties a bare word to a skill already named
  const tied = (from: number, step: -1 | 1, strong: boolean): boolean => {
    let joined = false;
    for (let k = from + step; k >= 0 && k < toks.length; k += step) {
      if (hits.has(k)) return joined && !hits.get(k)!.ignored;
      if (!CONNECTORS.has(toks[k].w)) return false;
      if (!strong || STRONG_CONNECTORS.has(toks[k].w)) joined = true;
    }
    return false;
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < toks.length; i++) {
      const { t, w } = toks[i];
      if (hits.has(i) || !nameable(w) || toks[i - 1]?.w === 'skill' || toks[i + 1]?.w === 'skill') continue;
      const res = resolve(w, skills, 'abbrev');
      if (!res) continue;
      const strong = MODE_WORDS.has(w);
      if ((tied(i, -1, strong) || tied(i, 1, strong)) && endsThere(toks, i, skills)) {
        hits.set(i, { at: i, typed: t, res, ignored: framed(toks, i) });
        changed = true;
      }
    }
  }

  // 3. a name left beside a launched skill is said, never silently dropped
  for (let i = 0; i < toks.length; i++) {
    const { t, w } = toks[i];
    if (hits.has(i) || !nameable(w)) continue;
    const res = resolve(w, skills, 'exact');
    if (res?.kind !== 'one') continue;
    const near = [i - 1, i + 1, i - 2].some((k) => hits.has(k) && !hits.get(k)!.ignored);
    if (near) hits.set(i, { at: i, typed: t, res, ignored: 'word' });
  }

  const seen = new Set<string>();
  for (const h of [...hits.values()].sort((a, b) => a.at - b.at)) {
    if (h.res!.kind === 'many') {
      if (!h.ignored) out.ambiguous.push({ typed: h.typed, candidates: h.res!.candidates });
      continue;
    }
    const { skill, close } = h.res!;
    if (h.ignored) out.ignored.push({ typed: h.typed, name: skill.name, why: h.ignored });
    else if (!seen.has(skill.name)) {
      seen.add(skill.name);
      out.launch.push({ name: skill.name, typed: h.typed, close });
    }
  }
  out.ignored = out.ignored.filter((i) => !seen.has(i.name));
  return out;
}

export const skillRequestsEmpty = (r: SkillRequests): boolean => !r.launch.length && !r.ambiguous.length && !r.unknown.length && !r.ignored.length;

// ---- what the agent reads ----

export const SKILL_SECTION_HEADING = '## Skills the owner named in the Request (part of the instruction, not thread context)';
export const SKILL_MAX_CHARS = 40_000;
export const SKILLS_MAX_CHARS = 80_000;

function instructionsOf(t: SkillText, request: string): { text: string; notes: string[] } {
  const front = /^---\n([\s\S]*?)\n---\n?/.exec(t.body);
  const notes: string[] = [];
  if (front && /^context:\s*fork\s*$/m.test(front[1])) notes.push('This skill is written to run in a subagent: run it with the Agent tool.');
  let text = t.body.slice(front?.[0].length ?? 0).trim();
  text = text.split('${CLAUDE_SKILL_DIR}').join(t.dir).split('${CLAUDE_PLUGIN_ROOT}').join(t.pluginRoot ?? t.dir);
  if (text.includes('$ARGUMENTS')) text = text.split('$ARGUMENTS').join(request);
  else notes.push('Its arguments: the Request section below.');
  if (/!`[^`]+`/.test(text)) notes.push('A line of the form !`command` was not run for you: run it and read its output.');
  return { text, notes };
}

/** The prompt section of the named skills; '' when the request names none. `texts` = the files of the skills to launch, by name. */
export function renderSkillSection(r: SkillRequests, texts: Readonly<Record<string, SkillText>>, request: string): string {
  const parts: string[] = [];
  if (r.launch.length) {
    parts.push(
      'By naming them the owner invoked them himself — also the ones reserved to the user (`disable-model-invocation`). Their instructions are loaded below: ' +
        'follow each one for real, in this order. Do not call the Skill tool for them, and do not say a skill is unavailable.',
    );
  }
  let total = 0;
  r.launch.forEach((l, i) => {
    const head = `### ${i + 1}. ${l.name}${l.close ? ` (the owner wrote « ${l.typed} »)` : ''}`;
    const t = texts[l.name];
    if (!t) {
      // a built-in has no file on disk
      parts.push(`${head}\nCall it with the Skill tool (\`${l.name}\`). If it cannot be called, tell the owner.`);
      return;
    }
    const { text, notes } = instructionsOf(t, request);
    total += text.length;
    const body = text.length > SKILL_MAX_CHARS || total > SKILLS_MAX_CHARS ? `Too long to show here: read ${t.dir}/SKILL.md in full before you start, and follow it.` : text;
    parts.push([head, `Base directory for this skill: ${t.dir}`, ...notes, body].join('\n\n'));
  });
  for (const a of r.ambiguous) parts.push(`The owner wrote « ${a.typed} », which may be ${a.candidates.join(' or ')}. Nothing was loaded for it: ask him which one before you do the work it would drive.`);
  for (const u of r.unknown) parts.push(`The owner wrote « ${u} »: no skill of this workspace has that name. If he meant a skill, say so in your answer; do not pick another one in its place.`);
  return parts.length ? [SKILL_SECTION_HEADING, ...parts].join('\n\n') : '';
}

/** The section goes right before the Request, which stays last. */
export function insertSkillSection(prompt: string, section: string): string {
  if (!section) return prompt;
  const at = prompt.lastIndexOf(REQUEST_HEADING);
  return at < 0 ? `${section}\n\n${prompt}` : `${prompt.slice(0, at)}${section}\n\n${prompt.slice(at)}`;
}

// ---- what the Slack answer says ----

/** A few French words under the bot's reply: what was used and what was not. Plain text (the caller escapes it). */
export function skillFooter(r: SkillRequests, skills: readonly SkillRef[]): string {
  const shown = (name: string): string => (skills.filter((s) => baseOf(s.name) === baseOf(name)).length > 1 ? name : baseOf(name));
  const lines: string[] = [];
  if (r.launch.length) lines.push(`Skill : ${r.launch.map((l) => `${shown(l.name)}${l.close ? ` (lu « ${l.typed} »)` : ''}`).join(' → ')}`);
  for (const a of r.ambiguous) lines.push(`${a.typed} : ${a.candidates.map(shown).join(' ou ')} ? Rien lancé`);
  if (r.unknown.length) lines.push(`Skill inconnu : ${r.unknown.join(', ')} (rien lancé)`);
  for (const i of r.ignored) {
    const why = { negated: 'négation', question: 'question à son sujet', mention: 'tu en parles' } as const;
    lines.push(i.why === 'word' ? `« ${i.typed} » lu comme un mot : écris /${baseOf(i.name)} pour lancer le skill` : `« ${i.typed} » pas lancé (${why[i.why]})`);
  }
  return lines.join('\n');
}
