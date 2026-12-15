// `POST /watch` (#898, spec #890): the host side of `orchestra watch` / `agent wait` — a tap on `platform.broadcast` (the fan-out the window and the daemon's attached app already
// ride) written as NDJSON to ONE streaming socket connection; the tap is removed when that connection closes, whoever closes it.
import type http from 'node:http';
import { onBroadcast } from './platform/index.ts';
import { pushLine, pushMatchesWs, resolveSubscriptions, subscriptionOfChannel, type WatchReadyLine, type WatchSubscription } from '../shared/watch-subscriptions.ts';

export interface WatchHostDeps {
  /** Whether `{id, key}` vouches a caller session (ADR 0008). Called only when the request names an `id`. Default: refuse nothing (tests). */
  vouches?: (id: string, key: string | undefined) => boolean;
  /** A target ref (id, branch or handle) → the full workspace id + its status, or null when unknown. Default: the ref is the id, status unknown. */
  resolveWs?: (ref: string) => { id: string; status: string | null } | null;
  now?: () => number;
}

/** A slow reader must not grow the host's memory without bound: past this many unwritten bytes the stream is dropped. */
export const WATCH_MAX_BUFFERED_BYTES = 8 * 1024 * 1024;

const live = new Set<() => void>();

/** Streams open right now (the « no subscription left behind » observable). */
export function watchStreamCount(): number {
  return live.size;
}

/** End every open stream — the hooks server's stop. */
export function closeAllWatchStreams(): void {
  for (const close of [...live]) close();
}

function refuse(res: http.ServerResponse, error: string): void {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: false, error }));
}

export function startWatchStream(req: http.IncomingMessage, res: http.ServerResponse, msg: Record<string, unknown>, deps: WatchHostDeps = {}): void {
  void req;
  const now = deps.now ?? Date.now;
  const id = typeof msg.id === 'string' && msg.id ? msg.id : null;
  if (id && deps.vouches && !deps.vouches(id, typeof msg.key === 'string' ? msg.key : undefined)) return refuse(res, 'watch: this session is not vouched (no key, a stale key, or another workspace’s id)');
  const words = Array.isArray(msg.subscriptions) ? msg.subscriptions.filter((x): x is string => typeof x === 'string') : [];
  const resolved = resolveSubscriptions(words);
  if (!resolved.ok) return refuse(res, resolved.error);
  let ws: string | null = null;
  let status: string | null = null;
  if (typeof msg.ws === 'string' && msg.ws) {
    const r = deps.resolveWs ? deps.resolveWs(msg.ws) : { id: msg.ws, status: null };
    if (!r) return refuse(res, `watch: no workspace '${msg.ws}'`);
    ws = r.id;
    status = r.status;
  }
  if (res.destroyed) return; // the client was gone before we ran: 'close' will not fire again
  const wanted = new Set(resolved.subs.map((s: WatchSubscription) => s.channel));

  res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache' });
  let closed = false;
  const write = (obj: unknown): void => {
    if (closed) return;
    res.write(JSON.stringify(obj) + '\n');
    if (res.writableLength > WATCH_MAX_BUFFERED_BYTES) close();
  };
  let untap: () => void = () => {};
  const close = (): void => {
    if (closed) return;
    closed = true;
    untap();
    live.delete(close);
    if (!res.writableEnded) res.end();
  };
  live.add(close);
  // armed BEFORE the ready line: a client that acts on « ready » can never miss the push it triggers
  untap = onBroadcast((channel, args) => {
    if (!wanted.has(channel)) return;
    const sub = subscriptionOfChannel(channel);
    if (!sub || !pushMatchesWs(sub, args, ws)) return;
    write(pushLine(sub, args, now()));
  });
  res.on('close', close); // the client went away (Ctrl-C, kill, a dead socket): no tap left behind
  res.on('error', close);
  const ready: WatchReadyLine = { type: 'watch-ready', subscriptions: resolved.subs.map((s) => s.subscription), ws, status };
  write(ready);
}
