// #1163 — the ONE terminal every `op` call of the connexion assistée goes through. 1Password approves per terminal (measured: four detached
// calls asked four times, three calls in one terminal asked once), so one approval serves every agent while it lasts. Electron-free.
// The terminal's output carries the secret: it is read, parsed and dropped — NEVER log it, never keep a scrollback.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IPty } from 'node-pty';
import { requirePinnedNative } from './native-pin.ts';

export interface OpRun {
  code: number;
  stdout: string;
  /** `op`'s own error text (no secret: values only ever go to stdout). */
  stderr: string;
}

const RS = '\x1e';
/** A POSIX shell that runs one command line at a time, without echoing it. */
const SHELL_LOOP = `stty -echo -onlcr 2>/dev/null; printf '\\036READY\\036'; while IFS= read -r c; do eval "$c"; done`;
const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;
/** Far above any item list; a runaway `op` must not grow the app's heap without bound. */
const MAX_OUTPUT = 32 * 1024 * 1024;

interface Live {
  term: IPty;
  buf: string;
  /** Called on every chunk and on exit while a command waits. */
  wake: (() => void) | null;
  dead: boolean;
}

export class OpTerminal {
  private live: Live | null = null;
  private dir: string | null = null;
  private readonly env: () => NodeJS.ProcessEnv;

  constructor(env: () => NodeJS.ProcessEnv = () => process.env) {
    this.env = env;
  }

  private async open(): Promise<Live> {
    if (this.live && !this.live.dead) return this.live;
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.env())) if (typeof v === 'string') env[k] = v;
    env.HISTFILE = '/dev/null';
    const pty = requirePinnedNative<typeof import('node-pty')>('node-pty', 'build/Release/pty.node');
    const term = pty.spawn('/bin/sh', ['-c', SHELL_LOOP], { cwd: os.homedir(), env, cols: 500, rows: 50 });
    const live: Live = { term, buf: '', wake: null, dead: false };
    term.onData((d) => {
      // Between two commands nothing is read: a late line of an abandoned one is dropped at the next `run`.
      if (live.buf.length < MAX_OUTPUT) live.buf += d;
      live.wake?.();
    });
    term.onExit(() => {
      live.dead = true;
      live.wake?.();
    });
    this.live = live;
    if ((await this.until(live, `${RS}READY${RS}`, 10_000)) === null) {
      this.close();
      throw new Error('the terminal for op did not start');
    }
    return live;
  }

  /** The text before `marker`, once it arrived; null on timeout or when the terminal died first. */
  private until(live: Live, marker: string | RegExp, ms: number): Promise<{ before: string; match: string[] } | null> {
    return new Promise((resolve) => {
      const re = typeof marker === 'string' ? new RegExp(marker) : marker;
      const done = (v: { before: string; match: string[] } | null): void => {
        clearTimeout(timer);
        live.wake = null;
        resolve(v);
      };
      const timer = setTimeout(() => done(null), ms);
      live.wake = () => {
        const m = re.exec(live.buf);
        if (m) {
          const before = live.buf.slice(0, m.index);
          live.buf = '';
          done({ before, match: [...m] });
        } else if (live.dead) done(null);
      };
      live.wake();
    });
  }

  /**
   * `<bin> <args…>` in the terminal. null = no answer within `timeoutMs`: the terminal is closed (the command may still be waiting on
   * the human) and the next call opens a fresh one. One caller at a time — the connexion assistée's queue guarantees it.
   */
  async run(bin: string, args: string[], timeoutMs: number): Promise<OpRun | null> {
    const live = await this.open();
    const nonce = randomBytes(8).toString('hex');
    // checked on every command: a tmp cleaner may remove the directory of a long-running app
    if (!this.dir || !fs.existsSync(this.dir)) this.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-op-'));
    const errFile = path.join(this.dir, `err-${nonce}`);
    live.buf = '';
    live.term.write(`${[bin, ...args].map(quote).join(' ')} 2>${quote(errFile)}; printf '\\036END ${nonce} %d\\036' "$?"\n`);
    const got = await this.until(live, new RegExp(`${RS}END ${nonce} (\\d+)${RS}`), timeoutMs);
    let stderr = '';
    try {
      stderr = fs.readFileSync(errFile, 'utf8');
    } catch {
      /* the command never started */
    }
    fs.rmSync(errFile, { force: true });
    if (!got) {
      const died = live.dead;
      this.close();
      return died ? { code: 1, stdout: '', stderr: stderr || 'the terminal for op closed' } : null;
    }
    return { code: Number(got.match[1]), stdout: got.before, stderr };
  }

  private close(): void {
    const live = this.live;
    this.live = null;
    if (!live || live.dead) return;
    live.dead = true;
    try {
      live.term.kill();
    } catch {
      /* already gone */
    }
  }

  dispose(): void {
    this.close();
    if (this.dir) fs.rmSync(this.dir, { recursive: true, force: true });
    this.dir = null;
  }
}
