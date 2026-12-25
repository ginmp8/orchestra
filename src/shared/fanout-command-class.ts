// #1156 — the ONE classing of a shell command a loop member ran: tests | typecheck | build | rig (the built app, end to end) | wait | other. Pure. Only the class is ever stored, never the command text.
export const COMMAND_CLASSES = ['tests', 'typecheck', 'build', 'rig', 'wait', 'other'] as const;
export type CommandClass = (typeof COMMAND_CLASSES)[number];
/** What the audit counts as « tests and checks ». */
export const CHECK_CLASSES: readonly CommandClass[] = ['tests', 'typecheck', 'build', 'rig'];

/** A command line that chains several kinds reads as the first of these it holds. */
const PRIORITY: readonly CommandClass[] = ['rig', 'tests', 'build', 'typecheck', 'wait', 'other'];
const strongest = (xs: CommandClass[]): CommandClass => PRIORITY.find((c) => xs.includes(c)) ?? 'other';

/** The simple commands of a shell line, as word lists: quotes keep their content as one word, comments and heredoc bodies are dropped. */
function simpleCommands(src: string): string[][] {
  const out: string[][] = [];
  let words: string[] = [], word = '', has = false;
  const heredocs: string[] = [];
  const endWord = (): void => { if (has) words.push(word); word = ''; has = false; };
  const endCommand = (): void => { endWord(); if (words.length) out.push(words); words = []; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '\\') { if (src[i + 1] !== '\n' && i + 1 < src.length) { word += src[i + 1]; has = true; } i++; continue; }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== c) { if (c === '"' && src[j] === '\\') j++; j++; }
      word += src.slice(i + 1, j); has = true; i = j; continue;
    }
    if (c === '#' && !has) { while (i + 1 < src.length && src[i + 1] !== '\n') i++; continue; }
    if (c === '<' && src[i - 1] !== '<' && src[i + 1] === '<' && src[i + 2] !== '<') {
      const m = /^<<-?\s*(['"]?)([A-Za-z_]\w*)\1/.exec(src.slice(i));
      if (m) { endWord(); heredocs.push(m[2]); i += m[0].length - 1; continue; }
    }
    if (c === '\n') {
      endCommand();
      while (heredocs.length) {
        const end = heredocs.shift()!;
        let nl = src.indexOf('\n', i + 1);
        while (i < src.length) {
          const line = src.slice(i + 1, nl === -1 ? src.length : nl);
          i = nl === -1 ? src.length : nl;
          if (line.trim() === end) break;
          nl = src.indexOf('\n', i + 1);
        }
      }
      continue;
    }
    if (c === '&' && (src[i - 1] === '>' || src[i + 1] === '>')) { word += c; has = true; continue; } // 2>&1, &>
    if (c === ';' || c === '|' || c === '&' || c === '(' || c === ')') { endCommand(); continue; }
    if (c === ' ' || c === '\t') { endWord(); continue; }
    word += c; has = true;
  }
  endCommand();
  return out;
}

const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '!', '{', '}', 'nohup', 'setsid', 'exec', 'command', 'sudo', 'stdbuf']);
const base = (w: string): string => w.slice(w.lastIndexOf('/') + 1);

/** The words from the program on: assignments, shell keywords and wrappers (timeout, env, nice, xvfb-run, flock…) removed. */
function unwrap(words: string[]): string[] {
  let w = words;
  for (;;) {
    const h = w[0];
    if (h === undefined) return w;
    if (/^[A-Za-z_]\w*\+?=/.test(h) || KEYWORDS.has(h)) { w = w.slice(1); continue; }
    const b = base(h);
    const skipFlags = (from: number, withValue: RegExp): number => { let i = from; while (w[i]?.startsWith('-')) i += withValue.test(w[i]) ? 2 : 1; return i; };
    if (b === 'time') { w = w.slice(skipFlags(1, /^-[fo]$/)); continue; }
    if (((b === 'uv' || b === 'poetry' || b === 'pipenv') && w[1] === 'run') || (b === 'bundle' && w[1] === 'exec')) { w = w.slice(skipFlags(2, /^--(with|group|extra)$/)); continue; }
    if (b === 'timeout') { w = w.slice(skipFlags(1, /^-[sk]$/) + 1); continue; } // then the duration
    if (b === 'env' || b === 'nice' || b === 'ionice' || b === 'xvfb-run' || b === 'stdbuf') { w = w.slice(skipFlags(1, /^-[nucsfep]$/)); continue; }
    if (b === 'flock') { w = w.slice(skipFlags(1, /^-[wE]$/) + 1); continue; }
    if (b === 'xargs') { w = w.slice(skipFlags(1, /^-[nPIdL]$/)); continue; }
    return w;
  }
}

/** A script named for the built app's end-to-end run. */
const RIG_FILE = /(^|\/)(e2e[-_.][^/]*|[^/]*[-_.]e2e[-_.][^/]*)\.(sh|mjs|js|ts|py)$|\.rig\.[cm]?[jt]s$|(^|\/)pause-canary\//;
const TEST_FILE = /(^|\/)(hermetic-test)\.mjs$/;
const CHECK_FILE = /(^|\/)check-[^/]*\.(sh|mjs|js|ts|py)$/;
const UNIT_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const fileClass = (p: string): CommandClass | null => (RIG_FILE.test(p) ? 'rig' : TEST_FILE.test(p) ? 'tests' : CHECK_FILE.test(p) ? 'typecheck' : null);

/** A package script / make target, by its name. */
function scriptClass(name: string): CommandClass {
  if (/(^|[:_-])(e2e|canary|rig|soak)([:_-]|$)/.test(name)) return 'rig';
  if (/(^|[:_-])(test|tests|spec)([:_-]|$)/.test(name)) return 'tests';
  if (/^(build|compile|dist|package|bundle)([:_-]|$)/.test(name)) return 'build';
  if (/^(typecheck|type-check|tsc|lint|check)([:_-]|$)/.test(name)) return 'typecheck';
  return 'other';
}

const PM_VALUE_FLAGS = /^(-C|--dir|--prefix|--filter|-F|--cwd|-w|--workspace)$/;

function classOfCommand(words: string[], depth: number): CommandClass {
  const w = unwrap(words);
  if (!w.length || depth > 4) return 'other';
  const head = base(w[0]), args = w.slice(1);
  const plain = args.filter((a) => !a.startsWith('-'));
  const own = fileClass(w[0]);
  if (own) return own;
  if (head === 'bash' || head === 'sh' || head === 'zsh') {
    const c = args.findIndex((a) => /^-[a-z]*c$/.test(a));
    if (c >= 0) return classOfLine(args[c + 1] ?? '', depth + 1);
    return plain[0] ? (fileClass(plain[0]) ?? 'other') : 'other';
  }
  if (head === 'node' || head === 'tsx' || head === 'ts-node' || head === 'electron') {
    const bin = args.findIndex((a) => /(^|\/)node_modules\/.+\/(tsc|vue-tsc|eslint|jest|vitest|mocha)(\.[cm]?js)?$/.test(a));
    if (bin >= 0) return classOfCommand([base(args[bin]).replace(/\.[cm]?js$/, ''), ...args.slice(bin + 1)], depth + 1);
    const script = plain.find((a) => /\.[cm]?[jt]sx?$/.test(a));
    const byFile = script ? fileClass(script) : null;
    if (byFile === 'rig') return 'rig';
    if (args.some((a) => a === '--test' || a.startsWith('--test=')) || (script && UNIT_FILE.test(script))) return 'tests';
    return byFile ?? 'other';
  }
  if (head === 'npm' || head === 'pnpm' || head === 'yarn' || head === 'bun') {
    const past = (from: number): number => { let k = from; while (args[k]?.startsWith('-')) k += PM_VALUE_FLAGS.test(args[k]) && !(head === 'pnpm' && args[k] === '-w') ? 2 : 1; return k; };
    let i = past(0);
    if (head === 'yarn' && args[i] === 'workspace') i = past(i + 2);
    const sub = args[i];
    if (sub === undefined) return 'other';
    if (sub === 'run' || sub === 'run-script') { const name = args[past(i + 1)]; return name ? scriptClass(name) : 'other'; }
    if (sub === 't' || sub === 'test') return 'tests';
    if (sub === 'exec' || sub === 'dlx' || sub === 'x') return classOfCommand(args.slice(i + 1).filter((a) => a !== '--'), depth + 1);
    if (/^(install|i|ci|add|remove|why|list|ls|view|info|outdated|audit|link|publish|pack|init|config|version|help)$/.test(sub)) return 'other';
    const asScript = scriptClass(sub);
    return asScript !== 'other' ? asScript : classOfCommand(args.slice(i), depth + 1); // `pnpm vitest`, `pnpm tsc`
  }
  if (head === 'npx' || head === 'bunx') { let i = 0; while (args[i]?.startsWith('-')) i += args[i] === '-p' || args[i] === '--package' ? 2 : 1; return classOfCommand(args.slice(i), depth + 1); }
  if (/^(jest|vitest|mocha|ava|pytest|rspec|phpunit)$/.test(head)) return 'tests';
  if (head === 'python' || head === 'python3') { const m = args.indexOf('-m'); return m >= 0 && /^(pytest|unittest)$/.test(args[m + 1] ?? '') ? 'tests' : m >= 0 && args[m + 1] === 'mypy' ? 'typecheck' : plain[0] ? (fileClass(plain[0]) ?? 'other') : 'other'; }
  if (head === 'go' || head === 'cargo' || head === 'deno') {
    const sub = plain[0] ?? '';
    return sub === 'test' || sub === 'nextest' ? 'tests' : sub === 'build' ? 'build' : /^(check|clippy|vet|lint)$/.test(sub) ? 'typecheck' : 'other';
  }
  if (head === 'make' || head === 'just') return plain.length ? strongest(plain.map(scriptClass)) : 'build';
  if (head === 'gradlew' || head === 'gradle' || head === 'mvn' || head === 'mvnw') return strongest(plain.map((a) => (a === 'verify' ? 'tests' : scriptClass(a))));
  if (/^(tsc|vue-tsc|tsgo|mypy|pyright|eslint)$/.test(head)) return args.includes('--version') || args.includes('-v') ? 'other' : 'typecheck';
  if (head === 'biome') return /^(check|lint|ci)$/.test(plain[0] ?? '') ? 'typecheck' : 'other';
  if (head === 'vite') return plain[0] === 'build' ? 'build' : 'other';
  if (/^(electron-builder|webpack|rollup|esbuild)$/.test(head)) return 'build';
  if (head === 'docker' && plain[0] === 'compose' && (plain[1] === 'run' || plain[1] === 'exec')) {
    let i = args.indexOf(plain[1]) + 1;
    while (args[i]?.startsWith('-')) i += /^-[euvpw]$/.test(args[i]) ? 2 : 1;
    return classOfCommand(args.slice(i + 1), depth + 1); // past the service name
  }
  if (head === 'docker') return plain[0] === 'build' || (plain[0] === 'compose' && plain[1] === 'build') || (plain[0] === 'buildx' && plain[1] === 'build') ? 'build' : 'other';
  if (head === 'playwright' || head === 'cypress') return /^(test|run)$/.test(plain[0] ?? '') ? 'rig' : 'other';
  if (head === 'orchestra') return args[0] === 'fanout' && args[1] === 'check' ? 'tests' : 'other';
  if (head === 'sleep' || head === 'wait' || head === 'inotifywait') return 'wait';
  if (head === 'gh') return (plain[0] === 'run' && plain[1] === 'watch') || (plain[0] === 'pr' && plain[1] === 'checks' && args.includes('--watch')) ? 'wait' : 'other';
  if (head === 'tail') return args.some((a) => a.startsWith('--pid')) ? 'wait' : 'other';
  return 'other';
}

/** `out="$(pnpm test)"`: the substitution an assignment holds runs too. */
const substitutions = (words: string[]): string[] => words.flatMap((w) => { const m = /^[A-Za-z_]\w*\+?=.*?\$\(([\s\S]*)\)/.exec(w); return m ? [m[1]] : []; });
function classOfLine(line: string, depth: number): CommandClass {
  if (depth > 4) return 'other';
  return strongest(simpleCommands(line).flatMap((w) => [classOfCommand(w, depth), ...substitutions(w).map((s) => classOfLine(s, depth + 1))]));
}

export function classifyCommand(command: string): CommandClass {
  return classOfLine(command, 0);
}
