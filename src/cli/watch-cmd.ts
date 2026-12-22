// `orchestra watch <subscription…> [--ws X]` and `orchestra agent wait <ws> --for … [--timeout D]` (#898, spec #890): clients of the host's streaming `POST /watch`.
import http from 'node:http';
import { getSocketPath } from './host-socket.ts';
import { ensureHostd } from './ensure-hostd.ts';
import { WAIT_TIMEOUT_EXIT_CODE } from '../shared/cli-exit-codes.ts';
import { WAIT_STATES, WAIT_SUBSCRIPTIONS, alreadyReached, isWaitState, lineReaches, lineRemoved, parseDuration, type WaitState } from '../shared/agent-wait.ts';
import { WATCH_SUBSCRIPTIONS, type WatchLine, type WatchReadyLine } from '../shared/watch-subscriptions.ts';

export const WATCH_USAGE = `usage: orchestra watch <subscription…> [--ws <workspace>]

Stream the host's pushes as NDJSON, one line per push, until Ctrl-C:
  {"at":<ms>,"sub":"onAgentEvent","channel":"agent:event","ws":"<id>","args":[…]}
<subscription> is \`all\` or a word of the list below (\`agent-event\`, or the host name \`onAgentEvent\`).
--ws X keeps only the pushes about workspace X (id, branch or handle); fleet-wide pushes are dropped then.

Subscriptions:
${WATCH_SUBSCRIPTIONS.map((s) => `  ${s.name.padEnd(26)} ${s.help}`).join('\n')}`;

export const AGENT_USAGE = `usage: orchestra agent wait <workspace> --for ${WAIT_STATES.join('|')} [--timeout <D>] [--json]

Block until the workspace reaches the state, then exit 0:
  idle         the workspace is idle now, or its turn ends (right after a send, before it flips to running, it reads idle: prefer turn-end then)
  needs-input  it already waits for the human, or raises a permission request / question
  turn-end     its NEXT turn ends (a turn that ended before the wait armed is missed)
--timeout D (500ms, 30s, 5m, 1h) gives up: exit ${WAIT_TIMEOUT_EXIT_CODE}, distinct from a failure (exit 1).`;

export interface WatchStream {
  /** The first line (watch-ready), then every push line. */
  lines: AsyncIterable<Record<string, unknown>>;
  close(): void;
}

/** Open `POST /watch`; a refusal (the host answers a JSON `{ok:false,error}`) throws its reason. */
export function openWatchStream(body: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): Promise<WatchStream> {
  const once = (): Promise<WatchStream> =>
    new Promise((resolve, reject) => {
      let socketPath: string;
      try {
        socketPath = getSocketPath(env);
      } catch (e) {
        reject(Object.assign(new Error(e instanceof Error ? e.message : String(e)), { hostUnreachable: true }));
        return;
      }
      const payload = JSON.stringify(body);
      const req = http.request(
        { socketPath, method: 'POST', path: '/watch', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } },
        (res) => {
          res.setEncoding('utf8');
          const type = String(res.headers['content-type'] ?? '');
          if (!type.includes('ndjson')) {
            let data = '';
            res.on('data', (c) => (data += c));
            res.on('end', () => {
              try {
                const j = JSON.parse(data) as { error?: string };
                // `refused` = the host said no in its own words (#1045 counts it apart from a broken stream).
                reject(Object.assign(new Error(j.error ?? `watch refused (HTTP ${res.statusCode})`), { refused: (j as { failed?: boolean }).failed !== true }));
              } catch {
                reject(new Error(`watch refused (HTTP ${res.statusCode}): ${data.slice(0, 200)}`));
              }
            });
            return;
          }
          async function* lines(): AsyncGenerator<Record<string, unknown>> {
            let buf = '';
            for await (const chunk of res) {
              buf += chunk as string;
              let nl: number;
              while ((nl = buf.indexOf('\n')) >= 0) {
                const l = buf.slice(0, nl);
                buf = buf.slice(nl + 1);
                if (l.trim()) yield JSON.parse(l) as Record<string, unknown>;
              }
            }
          }
          resolve({ lines: lines(), close: () => req.destroy() });
        },
      );
      req.on('error', (err) => {
        const code = (err as NodeJS.ErrnoException).code;
        const e = new Error(`could not reach Orchestra socket at ${socketPath}: ${err.message}`);
        reject(code === 'ECONNREFUSED' || code === 'ENOENT' ? Object.assign(e, { hostUnreachable: true }) : e);
      });
      req.end(payload);
    });
  return once().catch(async (e) => {
    if (!(e as { hostUnreachable?: boolean }).hostUnreachable) throw e;
    let started: string;
    try {
      started = await ensureHostd();
    } catch (startErr) {
      throw new Error(`${e.message}\n${startErr instanceof Error ? startErr.message : String(startErr)}`);
    }
    if (started === 'none') throw e;
    return once();
  });
}

export interface WatchCmdIo {
  out: (s: string) => void;
  err: (s: string) => void;
  open?: (body: Record<string, unknown>) => Promise<WatchStream>;
  /** #1045: the command ends non-zero because it was REFUSED (usage, host said no), not because something broke. */
  refused?: () => void;
  /** The caller's session identity (the host vouches it); absent for a human's shell. */
  identity?: () => { id?: string; key?: string };
}

const envIdentity = (): { id?: string; key?: string } => ({
  id: (process.env.ORCHESTRA_WS_ID || process.env.ORCHESTRA_WS_ID_IDENTITY)?.trim() || undefined,
  key: process.env.ORCHESTRA_SESSION_KEY?.trim() || undefined,
});

function takeFlag(args: string[], name: string): string | undefined | null {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, v === undefined ? 1 : 2);
  return v === undefined || v.startsWith('--') ? null : v;
}

/** A usage refusal: print, mark, exit 1. */
const usage = (io: WatchCmdIo, message: string): number => (io.refused?.(), io.err(message), 1);
/** The stream could not be opened: the host's own refusal is marked, a transport failure is not. */
const unopened = (io: WatchCmdIo, e: unknown): number => {
  if ((e as { refused?: boolean }).refused) io.refused?.();
  io.err(`${e instanceof Error ? e.message : String(e)}\n`);
  return 1;
};

/** `watch`: prints one NDJSON line per push; resolves with the exit code when the stream ends or `stop` aborts it. */
export async function runWatch(argv: string[], io: WatchCmdIo, stop?: AbortSignal): Promise<number> {
  const args = [...argv];
  const ws = takeFlag(args, '--ws');
  if (ws === null) return usage(io, 'orchestra watch: --ws needs a workspace\n');
  const json = args.includes('--json');
  const words = args.filter((a) => a !== '--json');
  const bad = words.find((a) => a.startsWith('--'));
  if (bad) return usage(io, `orchestra watch: unknown option ${bad}\n`);
  let stream: WatchStream;
  try {
    stream = await (io.open ?? openWatchStream)({ ...(io.identity ?? envIdentity)(), subscriptions: words, ...(ws ? { ws } : {}) });
  } catch (e) {
    return unopened(io, e);
  }
  void json; // the stream IS NDJSON: --json is accepted, never needed
  if (stop?.aborted) return (stream.close(), 0); // Ctrl-C during the connect
  stop?.addEventListener('abort', () => stream.close(), { once: true });
  try {
    for await (const l of stream.lines) {
      if ((l as { type?: string }).type === 'watch-ready') continue;
      io.out(JSON.stringify(l) + '\n');
    }
  } catch (e) {
    if (stop?.aborted) return 0;
    return (io.err(`orchestra watch: the stream broke: ${e instanceof Error ? e.message : String(e)}\n`), 1);
  }
  if (stop?.aborted) return 0;
  io.err('orchestra watch: the host closed the stream\n');
  return 1;
}

/** `agent wait`: 0 = the state was reached, WAIT_TIMEOUT_EXIT_CODE = `--timeout` expired, 1 = refusal / broken stream. */
export async function runAgentWait(argv: string[], io: WatchCmdIo): Promise<number> {
  const args = [...argv];
  const json = ((i) => (i >= 0 ? (args.splice(i, 1), true) : false))(args.indexOf('--json'));
  const forRaw = takeFlag(args, '--for');
  const timeoutRaw = takeFlag(args, '--timeout');
  const bad = args.find((a) => a.startsWith('--'));
  if (bad) return usage(io, `orchestra agent wait: unknown option ${bad}\n${AGENT_USAGE}\n`);
  const target = args[0];
  if (!target || args.length > 1) return usage(io, `orchestra agent wait: needs exactly one target workspace (never defaults to yourself)\n${AGENT_USAGE}\n`);
  if (!forRaw || !isWaitState(forRaw)) return usage(io, `orchestra agent wait: --for must be one of ${WAIT_STATES.join(', ')}\n${AGENT_USAGE}\n`);
  const want: WaitState = forRaw;
  let timeoutMs: number | null = null;
  if (timeoutRaw !== undefined) {
    timeoutMs = timeoutRaw === null ? null : parseDuration(timeoutRaw);
    if (timeoutMs === null) return usage(io, `orchestra agent wait: --timeout must be a positive duration (500ms, 30s, 5m, 1h)\n`);
  }
  let stream: WatchStream;
  try {
    stream = await (io.open ?? openWatchStream)({ ...(io.identity ?? envIdentity)(), subscriptions: [...WAIT_SUBSCRIPTIONS], ws: target });
  } catch (e) {
    return unopened(io, e);
  }
  let timedOut = false;
  const timer = timeoutMs === null ? null : setTimeout(() => ((timedOut = true), stream.close()), timeoutMs);
  const finish = (): void => {
    if (timer) clearTimeout(timer);
    stream.close();
  };
  let wsId = target;
  try {
    for await (const l of stream.lines) {
      if ((l as { type?: string }).type === 'watch-ready') {
        const ready = l as unknown as WatchReadyLine;
        wsId = ready.ws ?? target;
        if (alreadyReached(want, ready)) return (finish(), reached(io, json, wsId, want, true));
        continue;
      }
      if (lineReaches(want, l as unknown as WatchLine)) return (finish(), reached(io, json, wsId, want, false));
      if (lineRemoved(l as unknown as WatchLine)) return (finish(), io.refused?.(), io.err(`orchestra agent wait: ${wsId} was removed before it was ${want}\n`), 1);
    }
  } catch (e) {
    if (!timedOut) return (finish(), io.err(`orchestra agent wait: the stream broke: ${e instanceof Error ? e.message : String(e)}\n`), 1);
  }
  finish();
  if (timedOut) {
    if (json) io.out(JSON.stringify({ ok: false, timeout: true, ws: wsId, for: want, timeout_ms: timeoutMs }) + '\n');
    io.err(`orchestra agent wait: timed out after ${timeoutRaw} waiting for ${wsId} to be ${want}\n`);
    return WAIT_TIMEOUT_EXIT_CODE;
  }
  io.err('orchestra agent wait: the host closed the stream before the state was reached\n');
  return 1;
}

function reached(io: WatchCmdIo, json: boolean, ws: string, state: WaitState, already: boolean): number {
  io.out(json ? JSON.stringify({ ok: true, ws, for: state, already }) + '\n' : `${ws} ${state}${already ? ' (already)' : ''}\n`);
  return 0;
}
