// #898 — one test per acceptance criterion, through the product's own modules: the real `startWatchStream` behind the `/watch` route shape hooks-server uses (pinned below),
// the real `platform.broadcast` seam the host's turns ride, and the real CLI clients (in-process `runWatch` / `runAgentWait`, and the BUILT cli.js as a child for exit codes + disconnects).
// MUTANTS (each turns the named test RED): W1 drop the `--ws` filter in pushMatchesWs → 1; W2 `lineReaches('turn-end')` always false → 2; W3 timeout exits 1 not WAIT_TIMEOUT_EXIT_CODE → 3; W4 no `res.on('close', close)` → 4.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { broadcastTapCount, initPlatform, platform, type OrchestraPlatform } from './platform/index.ts';
import { startWatchStream, watchStreamCount } from './watch-host.ts';
import { runAgentWait, runWatch, type WatchCmdIo } from '../cli/watch-cmd.ts';
import { WAIT_TIMEOUT_EXIT_CODE } from '../shared/cli-exit-codes.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, '..', '..', 'dist-electron', 'cli.js');
const needsCli = { skip: fs.existsSync(CLI) ? false : 'dist-electron/cli.js not built — run `pnpm run build:cli`' };

// the workspaces of the fake host: B (the target), C (another one) — and B's status for the « already » reads
const STATUS: Record<string, string> = { B: 'running', C: 'running' };
let server: http.Server;
let sock: string;
let dir: string;

before(async () => {
  initPlatform({ kind: 'electron', broadcast: () => {} } as unknown as OrchestraPlatform); // the seam's base impl: the window is not under test, the taps are
  dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'watch898-'));
  sock = path.join(dir, 's.sock');
  // the same shape as hooks-server.ts: read the body, parse it, `/watch` → startWatchStream
  server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const msg = JSON.parse(body) as Record<string, unknown>;
      if (req.url === '/watch') {
        startWatchStream(req, res, msg, { resolveWs: (ref) => (ref in STATUS ? { id: ref, status: STATUS[ref] } : null) });
        return;
      }
      res.writeHead(200).end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(sock, r));
  process.env.ORCHESTRA_SOCK = sock;
});
after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
});

const ev = (type: string, extra: Record<string, unknown> = {}) => ({ type, seq: 1, at: 1, ...extra });
/** the events of one turn, as the agent session manager broadcasts them */
function turn(ws: string, text: string): void {
  platform.broadcast('agent:event', ws, ev('user-message', { text }));
  platform.broadcast('agent:event', ws, ev('assistant-text', { text: `re: ${text}` }));
  platform.broadcast('agent:event', ws, ev('turn-end'));
}
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) assert.fail(`timed out waiting for: ${what}`);
    await tick(10);
  }
}
function io(): WatchCmdIo & { lines: string[]; errs: string[] } {
  const lines: string[] = [];
  const errs: string[] = [];
  return { lines, errs, out: (s) => lines.push(...s.split('\n').filter(Boolean)), err: (s) => errs.push(s) };
}

test('1. watch --ws B prints one NDJSON line per event of B’s turn, and nothing for another workspace', async () => {
  const w = io();
  const ac = new AbortController();
  const done = runWatch(['agent-event', '--ws', 'B'], w, ac.signal);
  const all = io();
  const doneAll = runWatch(['agent-event'], all, ac.signal); // positive control: no --ws sees both workspaces
  await until(() => watchStreamCount() === 2, 'both streams armed');
  turn('B', 'hello'); // the turn `agent send B` starts: 3 events
  turn('C', 'noise'); // another workspace's turn
  platform.broadcast('usage:update', {}); // a fleet-wide push is not about B either
  await until(() => w.lines.length >= 3 && all.lines.length >= 6, 'the lines');
  await tick();
  ac.abort();
  assert.equal(await done, 0);
  assert.equal(await doneAll, 0);
  const got = w.lines.map((l) => JSON.parse(l) as { ws: string; sub: string; args: [string, { type: string }] });
  assert.deepEqual(got.map((l) => l.args[1].type), ['user-message', 'assistant-text', 'turn-end']);
  assert.ok(got.every((l) => l.ws === 'B' && l.sub === 'onAgentEvent' && l.args[0] === 'B'));
  assert.equal(all.lines.length, 6, 'control: without --ws both turns arrive (the filter is what keeps C out)');
});

test('2. agent wait B --for turn-end returns when B’s turn ends; --for needs-input when B raises a permission request', async () => {
  const w = io();
  let code: number | null = null;
  void runAgentWait(['B', '--for', 'turn-end'], w).then((c) => (code = c));
  await until(() => watchStreamCount() === 1, 'armed');
  platform.broadcast('agent:event', 'B', ev('assistant-text', { text: 'x' }));
  turn('C', 'other'); // another workspace's turn end must not release it
  await tick(150);
  assert.equal(code, null, 'not released by a non-final event or by C’s turn end');
  platform.broadcast('agent:event', 'B', ev('turn-end'));
  await until(() => code !== null, 'turn-end released');
  assert.equal(code, 0);
  assert.match(w.lines.join(''), /B turn-end/);

  const n = io();
  let ncode: number | null = null;
  void runAgentWait(['B', '--for', 'needs-input'], n).then((c) => (ncode = c));
  await until(() => watchStreamCount() === 1, 'armed (needs-input)');
  platform.broadcast('agent:event', 'B', ev('turn-end')); // a turn end is not a request for input
  await tick(150);
  assert.equal(ncode, null);
  platform.broadcast('agent:event', 'B', ev('permission-request', { requestId: 'r1', toolName: 'Bash' }));
  await until(() => ncode !== null, 'permission request released');
  assert.equal(ncode, 0);
});

test('2b. already-true states return at once: idle on an idle workspace, needs-input on a waiting one', async () => {
  STATUS.B = 'idle';
  assert.equal(await runAgentWait(['B', '--for', 'idle', '--timeout', '2s'], io()), 0);
  STATUS.B = 'waiting';
  assert.equal(await runAgentWait(['B', '--for', 'needs-input', '--timeout', '2s'], io()), 0);
  STATUS.B = 'running';
});

test('3. --timeout reached → the distinct timeout exit code, not the failure code (the built CLI as a process)', needsCli, async () => {
  const run = (args: string[]) =>
    new Promise<{ code: number | null; stderr: string }>((resolve) => {
      const p = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ORCHESTRA_SOCK: sock } });
      let stderr = '';
      p.stderr.on('data', (c) => (stderr += c));
      p.on('close', (code) => resolve({ code, stderr }));
    });
  const t = await run(['agent', 'wait', 'B', '--for', 'turn-end', '--timeout', '300ms']);
  assert.equal(t.code, WAIT_TIMEOUT_EXIT_CODE);
  assert.notEqual(t.code, 1);
  assert.match(t.stderr, /timed out after 300ms/);
  const unknown = await run(['agent', 'wait', 'nope', '--for', 'idle', '--timeout', '300ms']); // a refusal is the failure code, never the timeout one
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /no workspace 'nope'/);
  assert.equal(await runAgentWait(['B', '--for', 'turn-end', '--timeout', '150ms'], io()), WAIT_TIMEOUT_EXIT_CODE); // in-process, same code
  assert.equal(watchStreamCount(), 0, 'the timed-out waits left nothing behind');
});

test('4. a watch client that disconnects leaves no subscription behind on the host (a killed CLI process, an aborted client)', needsCli, async () => {
  assert.equal(watchStreamCount(), 0);
  const base = broadcastTapCount();
  const p = spawn(process.execPath, [CLI, 'watch', 'agent-event', '--ws', 'B'], { env: { ...process.env, ORCHESTRA_SOCK: sock } });
  let out = '';
  p.stdout.on('data', (c) => (out += c));
  await until(() => watchStreamCount() === 1, 'the CLI’s stream armed');
  assert.equal(broadcastTapCount(), base + 1);
  turn('B', 'live');
  await until(() => out.split('\n').filter(Boolean).length >= 3, 'the CLI printed B’s turn');
  p.kill('SIGKILL'); // no goodbye: a dead client
  await until(() => watchStreamCount() === 0, 'the host noticed the disconnect');
  assert.equal(broadcastTapCount(), base, 'its broadcast tap is gone');
  // an aborted in-process client, too
  const ac = new AbortController();
  const done = runWatch(['all'], io(), ac.signal);
  await until(() => watchStreamCount() === 1, 'second client armed');
  ac.abort();
  await done;
  await until(() => watchStreamCount() === 0 && broadcastTapCount() === base, 'aborted client cleaned');
});

test('pin: hooks-server routes `/watch` to startWatchStream with the live wiring and closes the streams on stop', () => {
  const src = fs.readFileSync(path.join(here, 'hooks-server.ts'), 'utf8');
  assert.match(src, /if \(route === '\/watch'\) \{[^}]*startWatchStream\(req, res, msg, watchHostDeps\);\s*return;\s*\}/s);
  assert.match(src, /export function stopHooksServer\(\): void \{\s*closeAllWatchStreams\(\);/);
});

test('2c. a target removed while waiting ends the wait with the failure code, never a hang', async () => {
  const w = io();
  let code: number | null = null;
  void runAgentWait(['B', '--for', 'idle'], w).then((c) => (code = c));
  await until(() => watchStreamCount() === 1, 'armed');
  platform.broadcast('workspace:removed', 'B');
  await until(() => code !== null, 'removal released the wait');
  assert.equal(code, 1);
  assert.match(w.errs.join(''), /removed/);
  assert.equal(await runAgentWait(['B', '--for', 'idle', '--timeout', '1000h'], io()), 1, 'an overflowing timeout is refused');
});
