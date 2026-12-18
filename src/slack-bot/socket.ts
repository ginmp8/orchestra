// Socket Mode client (#813, ADR 0015): `apps.connections.open` (app token) → one WebSocket; every `events_api` envelope is acked at
// once, then handed to `onEvent`. Reconnects with backoff on any close / error / `disconnect` message and reports the state
// through `onHealth` (never the URL — it carries a ticket — and never a token).

import WebSocket from 'ws';
import type { SlackApi } from './api.ts';

export interface SocketModeDeps {
  api: SlackApi;
  onEvent: (payload: unknown) => void;
  onHealth: (h: { state: 'connected' } | { state: 'disconnected'; reason: string }) => void;
  log: (line: string) => void;
  /** Liveness probe period / allowed silence (ms) — tests shorten them. */
  pingEveryMs?: number;
  silenceMs?: number;
}

export interface SocketMode {
  stop(): void;
}

const MAX_BACKOFF_MS = 30_000;
// A half-open socket (network drop, suspend) fires no close/error: we ping, and anything heard counts as alive; silence ⇒ reconnect.
const PING_EVERY_MS = 10_000;
const SILENCE_MS = 30_000;

export function startSocketMode(d: SocketModeDeps): SocketMode {
  let stopped = false;
  let ws: WebSocket | null = null;
  let backoff = 1000;
  let timer: NodeJS.Timeout | null = null;

  const retry = (reason: string): void => {
    if (stopped) return;
    d.onHealth({ state: 'disconnected', reason });
    const wait = backoff;
    backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
    d.log(`socket mode: ${reason} — reconnecting in ${wait} ms`);
    timer = setTimeout(() => void connect(), wait);
  };

  async function connect(): Promise<void> {
    if (stopped) return;
    const open = await d.api.call('apps.connections.open', {}, { token: 'app' });
    const url = typeof open.url === 'string' ? open.url : '';
    if (!open.ok || !url) return retry(`apps.connections.open: ${open.error ?? 'no url'}`);
    let opened = false;
    const sock = new WebSocket(url, { handshakeTimeout: 15_000 });
    ws = sock;
    let done = false;
    let heardAt = Date.now();
    const heard = (): void => {
      heardAt = Date.now();
    };
    const silence = d.silenceMs ?? SILENCE_MS;
    const probe = setInterval(() => {
      if (Date.now() - heardAt > silence) return lost(`no traffic for ${Math.round((Date.now() - heardAt) / 1000)} s`);
      try {
        sock.ping();
      } catch {
        /* not open yet — the handshake timeout covers it */
      }
    }, d.pingEveryMs ?? PING_EVERY_MS);
    probe.unref?.();
    const lost = (reason: string): void => {
      if (done) return;
      done = true;
      clearInterval(probe);
      if (ws === sock) ws = null;
      try {
        sock.terminate();
      } catch {
        /* already closed */
      }
      retry(reason);
    };
    sock.on('open', () => {
      opened = true;
      heard();
    });
    sock.on('pong', heard);
    sock.on('ping', heard);
    sock.on('message', (raw) => {
      heard();
      let m: { type?: string; envelope_id?: string; payload?: unknown; reason?: string };
      try {
        m = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (m.type === 'hello') {
        backoff = 1000;
        d.onHealth({ state: 'connected' });
        return;
      }
      if (m.type === 'disconnect') return lost(`slack asked to reconnect (${String(m.reason ?? 'refresh')})`);
      if (typeof m.envelope_id === 'string') sock.send(JSON.stringify({ envelope_id: m.envelope_id })); // ack first, always
      if (m.type === 'events_api') d.onEvent(m.payload);
    });
    sock.on('close', () => lost(opened ? 'connection closed' : 'could not connect'));
    sock.on('error', (e) => lost(`socket error: ${(e as NodeJS.ErrnoException).code ?? 'error'}`));
  }

  void connect();
  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      try {
        ws?.terminate();
      } catch {
        /* already closed */
      }
    },
  };
}
