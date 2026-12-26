// #1159: Node 24 (Electron 45) refuses a unix socket path over 107 bytes where Node 20 cut it — a long ORCHESTRA_HOME must still attach.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { defaultAttachSocketPath } from './hostd-client.ts';

test('the attach socket of a long ORCHESTRA_HOME listens and connects; a short home keeps its plain path', async (t) => {
  assert.equal(defaultAttachSocketPath('/home/x/.orchestra'), '/home/x/.orchestra/hostd-attach.sock');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'oa-'));
  const home = path.join(root, 'h'.repeat(Math.max(1, 95 - root.length)));
  fs.mkdirSync(home, { recursive: true });
  const sock = defaultAttachSocketPath(home);
  assert.equal(Buffer.byteLength(sock), 107);
  const server = net.createServer((c) => c.end('ok'));
  t.after(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }); });
  await new Promise<void>((res, rej) => { server.once('error', rej); server.listen(sock, res); });
  const got = await new Promise<string>((res, rej) => { let b = ''; net.createConnection(sock).on('data', (d) => { b += d; }).on('end', () => res(b)).on('error', rej); });
  assert.equal(got, 'ok');
});

test('a long ORCHESTRA_HOME with accents is cut between characters, never to more than 107 bytes', () => {
  for (const pad of ['', 'a']) { // one of the two puts the cut inside an « é »
    const sock = defaultAttachSocketPath(`/h/${pad}${'é'.repeat(80)}`);
    assert.ok(Buffer.byteLength(sock) <= 107 && Buffer.byteLength(sock) >= 106 && !sock.includes('�'), `${Buffer.byteLength(sock)}: ${sock}`);
  }
});
