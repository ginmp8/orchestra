// Socket Mode liveness: a half-open socket (no close, no error, nothing heard) must be dropped and reconnected.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { startSocketMode } from './socket.ts';

async function server(opts: { autoPong: boolean }) {
  const srv = http.createServer();
  const wss = new WebSocketServer({ server: srv, autoPong: opts.autoPong });
  let connections = 0;
  wss.on('connection', (ws) => {
    connections++;
    ws.send(JSON.stringify({ type: 'hello' }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as { port: number }).port;
  return {
    url: `ws://127.0.0.1:${port}/`,
    connections: () => connections,
    close: () => {
      for (const c of wss.clients) c.terminate();
      wss.close();
      srv.close();
    },
  };
}

async function run(autoPong: boolean) {
  const s = await server({ autoPong });
  const health: string[] = [];
  const logs: string[] = [];
  const sm = startSocketMode({
    api: { call: async () => ({ ok: true, url: s.url }) },
    onEvent: () => {},
    onHealth: (h) => health.push(h.state === 'connected' ? 'connected' : `disconnected:${h.reason}`),
    log: (l) => logs.push(l),
    pingEveryMs: 50,
    silenceMs: 200,
  });
  await new Promise((r) => setTimeout(r, 1600));
  sm.stop();
  s.close();
  return { health, logs, connections: s.connections() };
}

test('a silent socket (server never answers pings) is dropped and reconnected', async () => {
  const r = await run(false);
  assert.ok(r.logs.some((l) => /no traffic for/.test(l)), r.logs.join('\n'));
  assert.ok(r.connections >= 2, `reconnected: ${r.connections}`);
});

test('a socket that answers pings stays up', async () => {
  const r = await run(true);
  assert.equal(r.connections, 1);
  assert.deepEqual(r.health, ['connected']);
  assert.deepEqual(r.logs, []);
});
