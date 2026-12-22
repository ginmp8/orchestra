// #1050 — which programs a Bash command line really runs: the word lists of every simple command, `$(…)` / backticks included.
// A word quoted in a string or lying in a heredoc body is data, never a command. Pure; not a shell (no expansion): it only finds command words.

const OPERATOR = new Set([';', '&', '|', '(', ')', '\n']);
const BLANK = new Set([' ', '\t', '\r']);

interface Heredoc { delim: string; quoted: boolean; stripTabs: boolean }

/** Every simple command of `source`, as its words (quotes removed; redirections dropped). */
export function shellCommands(source: string): string[][] {
  const out: string[][] = [];
  let i = 0;
  let tick = false; // the innermost list is a backtick one: the next backtick closes it, it opens nothing

  const at = (s: string): boolean => source.startsWith(s, i);

  /** A list of commands up to `end` (`)` or a backtick; undefined = end of input). Consumes `end`. */
  function list(end?: ')' | '`'): void {
    const outer = tick;
    tick = end === '`';
    commands(end);
    tick = outer;
  }

  function commands(end?: ')' | '`'): void {
    let words: string[] = [];
    let heredocs: Heredoc[] = [];
    let depth = 0; // ( … ) subshells opened in this list
    let cases = 0; // `case … esac`: its `pattern)` closes nothing
    const flush = () => {
      if (words.length) out.push(words);
      words = [];
    };
    while (i < source.length) {
      const c = source[i];
      if (end === '`' && c === '`') { i++; flush(); return; }
      if (BLANK.has(c)) { i++; continue; }
      if (c === '\\' && source[i + 1] === '\n') { i += 2; continue; }
      if (c === '#') { while (i < source.length && source[i] !== '\n') i++; continue; }
      if (at('((') && (!words.length || words[words.length - 1] === 'for')) { arithmetic(); continue; } // its `<<` is a shift
      if (at('<<<')) { i += 3; skipBlanks(); word(); continue; }
      if (at('<<')) {
        i += 2;
        const stripTabs = source[i] === '-';
        if (stripTabs) i++;
        skipBlanks();
        const start = i;
        const delim = word();
        if (delim) heredocs.push({ delim, quoted: /['"\\]/.test(source.slice(start, i)), stripTabs });
        continue;
      }
      if ((c === '<' || c === '>') && source[i + 1] === '(') { i += 2; list(')'); continue; }
      if (c === '<' || c === '>' || at('&>')) {
        // a redirection: the fd number before it and the target after it are no arguments
        if (words.length && /^\d+$/.test(words[words.length - 1]) && /\d/.test(source[i - 1] ?? '')) words.pop();
        while (i < source.length && /[<>&|]/.test(source[i])) i++;
        skipBlanks();
        if (source[i] !== '(') word();
        continue;
      }
      if (OPERATOR.has(c)) {
        i++;
        if (c === ')') {
          if (depth > 0) depth--;
          else if (cases === 0 && end === ')') { flush(); return; }
        } else if (c === '(') depth++;
        flush();
        if (c === '\n') { for (const h of heredocs) body(h, end === ')'); heredocs = []; }
        continue;
      }
      const w = word();
      if (w === 'case' && !words.length) cases++;
      else if (w === 'esac' && !words.length && cases > 0) cases--;
      words.push(w);
    }
    flush();
  }

  function skipBlanks(): void {
    while (i < source.length && BLANK.has(source[i])) i++;
  }

  /** One word from `i`: quoted parts are literal text, substitutions inside it are parsed as commands. */
  function word(): string {
    let w = '';
    while (i < source.length) {
      const c = source[i];
      if (BLANK.has(c) || OPERATOR.has(c) || c === '<' || c === '>') break;
      if (c === '`') {
        if (tick) break;
        i++;
        list('`');
        continue;
      }
      if (c === '\\') {
        if (source[i + 1] !== '\n') w += source[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (c === "'") { const e = close("'", i + 1); w += source.slice(i + 1, e); i = e + 1; continue; }
      if (at("$'")) {
        i += 2;
        while (i < source.length && source[i] !== "'") { if (source[i] === '\\') i++; w += source[i++] ?? ''; }
        i++;
        continue;
      }
      if (c === '"') { w += double(); continue; }
      if (c === '$') { w += dollar(); continue; }
      w += c;
      i++;
    }
    return w;
  }

  function close(ch: string, from: number): number {
    const e = source.indexOf(ch, from);
    return e < 0 ? source.length : e;
  }

  function double(): string {
    let w = '';
    i++;
    while (i < source.length && source[i] !== '"') {
      if (source[i] === '\\') { w += source[i + 1] ?? ''; i += 2; continue; }
      if (source[i] === '$') { w += dollar(); continue; }
      if (source[i] === '`' && !tick) { i++; list('`'); continue; }
      w += source[i++];
    }
    i++;
    return w;
  }

  /** `$(…)` runs commands; `$((…))`, `${…}` and `$NAME` do not. */
  function dollar(): string {
    if (at('$((')) { i++; arithmetic(); return ''; }
    if (at('$(')) { i += 2; list(')'); return ''; }
    if (at('${')) {
      const e = close('}', i + 2);
      const text = source.slice(i, e + 1);
      i = e + 1;
      return text;
    }
    i++;
    return '$';
  }

  /** `((…))`, from its first parenthesis. */
  function arithmetic(): void {
    let n = 0;
    for (; i < source.length; i++) {
      if (source[i] === '(') n++;
      else if (source[i] === ')' && --n === 0) { i++; break; }
    }
  }

  /** A heredoc body is data; an unquoted delimiter still runs the substitutions written in it. */
  function body(h: Heredoc, inSubstitution: boolean): void {
    while (i < source.length) {
      const nl = close('\n', i);
      const line = source.slice(i, nl);
      const text = h.stripTabs ? line.replace(/^\t+/, '') : line;
      if (text === h.delim) { i = nl + 1; return; }
      // `EOF)`: bash ends the body there too, and the parenthesis closes the substitution
      if (inSubstitution && text.startsWith(`${h.delim})`)) { i += line.length - text.length + h.delim.length; return; }
      if (!h.quoted) {
        while (i < source.length && source[i] !== '\n') {
          if (source[i] === '\\') i += 2;
          else if (at('$(') && !at('$((')) { i += 2; list(')'); }
          else if (source[i] === '`') { i++; list('`'); }
          else i++;
        }
        i++;
      } else i = nl + 1;
    }
  }

  list();
  return out;
}

const KEYWORD = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '!', '{', '}', 'time', 'coproc']);
/** Commands that run the command written after them: their own options (those taking a value) and how many plain operands come first. */
const WRAPPERS: Record<string, { valued: readonly string[]; operands: number }> = {
  timeout: { valued: ['-s', '-k', '--signal', '--kill-after'], operands: 1 },
  nohup: { valued: [], operands: 0 },
  setsid: { valued: [], operands: 0 },
  exec: { valued: ['-a'], operands: 0 },
  command: { valued: [], operands: 0 },
  env: { valued: ['-u', '--unset', '-C', '--chdir'], operands: 0 },
  nice: { valued: ['-n', '--adjustment'], operands: 0 },
  stdbuf: { valued: [], operands: 0 },
  sudo: { valued: ['-u', '-g'], operands: 0 },
  xargs: { valued: ['-n', '-I', '-P', '-d', '-L'], operands: 0 },
};
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;

/** The program a simple command runs and its arguments: keywords, `VAR=x` and wrappers (`timeout 30 …`) skipped. */
export function programOf(words: readonly string[]): { program: string; args: string[] } | undefined {
  let i = 0;
  const skipPrefix = () => {
    while (i < words.length && (KEYWORD.has(words[i]) || ASSIGNMENT.test(words[i]))) i++;
  };
  skipPrefix();
  for (;;) {
    const name = words[i]?.split('/').pop() ?? '';
    const wrapper = Object.prototype.hasOwnProperty.call(WRAPPERS, name) ? WRAPPERS[name] : undefined;
    if (!wrapper) break;
    i++;
    while (words[i]?.startsWith('-')) {
      if (name === 'command' && /^-[vV]$/.test(words[i])) return undefined; // a lookup, not a run
      i += wrapper.valued.includes(words[i]) ? 2 : 1;
    }
    i += wrapper.operands;
    skipPrefix();
  }
  return i < words.length ? { program: words[i], args: words.slice(i + 1) } : undefined;
}

/** The argument lists of every run of the program named `name` (by basename) in `source`. */
export function invocationsOf(name: string, source: string): string[][] {
  return shellCommands(source)
    .map(programOf)
    .filter((p): p is { program: string; args: string[] } => p !== undefined && p.program.split('/').pop() === name)
    .map((p) => p.args);
}
