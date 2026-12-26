// #1159: Node 24 (Electron 45) refuses a unix socket path over 107 bytes. #1201: a home too long to hold the socket still attaches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { attachHostdClient, defaultAttachSocketPath } from './hostd-client.ts';
import { createAttachServer } from './hostd-server.ts';
import { HOSTD_ATTACH_TOKEN_NAME } from '../shared/hostd-protocol.ts';

/** A real directory whose path is exactly `bytes` long. */
function homeOf(root: string, bytes: number): string {
  const home = path.join(root, 'h'.repeat(bytes - root.length - 1));
  assert.equal(Buffer.byteLength(home), bytes);
  fs.mkdirSync(home, { recursive: true });
  return home;
}

test('the attach socket of a long ORCHESTRA_HOME listens and connects; a short home keeps its plain path', async (t) => {
  assert.equal(defaultAttachSocketPath('/home/x/.orchestra'), '/home/x/.orchestra/hostd-attach.sock');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-'));
  const home = homeOf(root, 96);
  const sock = defaultAttachSocketPath(home);
  assert.equal(sock, path.join(home, 'hostd-attach.sock').slice(0, 107), 'the cut stays in the file name: what a running daemon of this home binds');
  const server = net.createServer((c) => c.end('ok'));
  t.after(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }); });
  await new Promise<void>((res, rej) => { server.once('error', rej); server.listen(sock, res); });
  const got = await new Promise<string>((res, rej) => { let b = ''; net.createConnection(sock).on('data', (d) => { b += d; }).on('end', () => res(b)).on('error', rej); });
  assert.equal(got, 'ok');
});

test('a home too long to hold the socket gets a short path of its own, outside it', () => {
  const homes = [106, 107, 200].map((n) => `/h/${'x'.repeat(n - 3)}`).concat(`/h/${'é'.repeat(80)}`);
  const socks = homes.map(defaultAttachSocketPath);
  for (const sock of socks) {
    assert.ok(Buffer.byteLength(sock) <= 107, sock);
    assert.match(path.basename(sock), /^hostd-[0-9a-f]{12}\.sock$/);
  }
  assert.equal(new Set(socks).size, homes.length, 'one socket per home');
});

// 106: a cut at 107 ended on the "/" (the daemon listened on the directory, EADDRINUSE); 116: it left the home (the app read no token).
for (const bytes of [106, 116]) {
  test(`the app attaches to the daemon of a home of ${bytes} bytes`, async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-'));
    const home = homeOf(root, bytes);
    const before = { home: process.env.ORCHESTRA_HOME, xdg: process.env.XDG_RUNTIME_DIR };
    process.env.ORCHESTRA_HOME = home;
    process.env.XDG_RUNTIME_DIR = root;
    let server: Awaited<ReturnType<typeof createAttachServer>> | undefined;
    let client: Awaited<ReturnType<typeof attachHostdClient>> | undefined;
    t.after(async () => {
      client?.close();
      await server?.close();
      for (const [k, v] of [['ORCHESTRA_HOME', before.home], ['XDG_RUNTIME_DIR', before.xdg]] as const) v === undefined ? delete process.env[k] : (process.env[k] = v);
      fs.rmSync(root, { recursive: true, force: true });
    });
    fs.writeFileSync(path.join(home, HOSTD_ATTACH_TOKEN_NAME), 'tok-1201', { mode: 0o600 });
    server = await createAttachServer({ token: 'tok-1201', socketPath: defaultAttachSocketPath(home), methods: new Map(), hostVersion: 'd', subscribe: () => () => {} });
    client = await attachHostdClient({ appVersion: 'a', retryMinMs: 20, firstAttachWindowMs: 500 });
    assert.equal(client.link().state, 'attached');
  });
}
