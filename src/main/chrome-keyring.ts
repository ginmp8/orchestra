// Synchro Chrome (#1161): the keyring's Chromium secret, the one `v11` cookies are sealed with. `secret-tool search` WITHOUT `--unlock`
// never prompts (measured: a locked item is listed with no `secret =` line), so a locked keyring costs nothing and blocks nothing.
// The secret only ever travels on the child's stdout pipe: never an argv, a file or a log. Electron-free.
import { spawn } from 'node:child_process';
import { probeEnv } from './linux-keyring.ts';

export type ChromiumSecret = { ok: true; secret: string } | { ok: false; reason: 'locked' | 'no-key' | 'unavailable' | 'no-tool' };

export const KEYRING_WAIT_MS = 10_000;

export function parseSecretSearch(status: number | null, stdout: string, stderr: string): ChromiumSecret {
  const secret = /^secret = (.+)$/m.exec(stdout)?.[1];
  if (secret) return { ok: true, secret };
  if (/locked/i.test(stderr)) return { ok: false, reason: 'locked' };
  if (status !== 0) return { ok: false, reason: 'unavailable' };
  return { ok: false, reason: /^\[.*\]$/m.test(stdout) ? 'locked' : 'no-key' };
}

let running = false;

/** Never kills the child: a client that vanishes mid-call has made gnome-keyring abort (linux-keyring.ts). Past the wait we stop listening. */
export function readChromiumSecret(
  opts: { env?: NodeJS.ProcessEnv; program?: string; waitMs?: number } = {},
): Promise<ChromiumSecret> {
  if (running) return Promise.resolve({ ok: false, reason: 'unavailable' });
  running = true;
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let done = false;
    const finish = (r: ChromiumSecret): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => finish({ ok: false, reason: 'unavailable' }), opts.waitMs ?? KEYRING_WAIT_MS);
    try {
      const child = spawn(opts.program ?? 'secret-tool', ['search', 'application', 'chromium'], {
        env: probeEnv(opts.env ?? process.env),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('error', (e: NodeJS.ErrnoException) => {
        running = false;
        finish({ ok: false, reason: e.code === 'ENOENT' ? 'no-tool' : 'unavailable' });
      });
      child.on('close', (status) => {
        running = false;
        finish(parseSecretSearch(status, out, err));
      });
    } catch {
      running = false;
      finish({ ok: false, reason: 'unavailable' });
    }
  });
}
