// #1206: « Relancer » from the phone / the CLI moves the open window too. The daemon's half, over the real attach socket and reverse call.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAttachServer } from './hostd-server.ts';
import { attachHostdClient } from './hostd-client.ts';
import { clientHandshake, serverHandshake } from './hostd-handshake-wiring.ts';
import { reverseServerSeams } from './hostd-reverse-wiring.ts';
import { answerHostRequest, type HostRequestHandlers } from './hostd-reverse-call.ts';
import { bindAttachedWindow, relaunchEverything, runningVersions } from './relaunch-everything.ts';
import { WINDOW_RELAUNCH_METHOD } from '../shared/window-relaunch.ts';
import type { RelaunchOpts, RelaunchResult } from './app-relaunch.ts';

const PHONE: RelaunchOpts = { requireUpdate: false, quitDelayMs: 500, by: 'phone' };
const CLI: RelaunchOpts = { requireUpdate: true, quitDelayMs: 0, by: 'cli' };
const NO_UPDATE: RelaunchResult = { ok: false, code: 'no-update', error: 'aucune nouvelle version installée' };

/** A daemon with its attach socket and, unless `window` is null, one attached window of that build answering with `handlers`. */
async function fleet(t: { after(fn: () => Promise<void> | void): void }, window: { build: string; handlers: HostRequestHandlers } | null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relaunch-all-'));
  const socketPath = path.join(dir, 'a.sock');
  const seams = reverseServerSeams();
  const server = await createAttachServer({ socketPath, hostVersion: '0.5.900', methods: new Map(), subscribe: () => () => {}, answerHello: serverHandshake('0.5.900'), ...seams });
  bindAttachedWindow(() => server.client());
  const client = window
    ? await attachHostdClient({ socketPath, ...clientHandshake(window.build), onUnknownFrame: (f, w) => void answerHostRequest(f, window.handlers, w) })
    : null;
  t.after(async () => {
    client?.close();
    bindAttachedWindow(() => null);
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { server, client };
}

/** A window that records what it was asked and answers `reply`. */
function windowSaying(reply: RelaunchResult, seen: unknown[] = []) {
  return { seen, handlers: { [WINDOW_RELAUNCH_METHOD]: (p: unknown) => { seen.push(p); return reply; } } };
}
const self = (reply: RelaunchResult, order: string[] = []) => (o: RelaunchOpts) => { order.push(`daemon:${o.by}`); return reply; };

test('phone: the open window is asked to relaunch BEFORE the daemon restarts, whatever its version', async (t) => {
  const order: string[] = [];
  const w = windowSaying({ ok: true });
  await fleet(t, { build: '0.5.497', handlers: { [WINDOW_RELAUNCH_METHOD]: (p) => { order.push('window'); return w.handlers[WINDOW_RELAUNCH_METHOD](p); } } });
  const r = await relaunchEverything(PHONE, { self: self({ ok: true }, order) });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(order, ['window', 'daemon:phone']);
  assert.deepEqual(w.seen, [{ requireUpdate: false, by: 'phone' }]);
});

test('no window open: nothing is asked and the daemon relaunches as before', async (t) => {
  await fleet(t, null);
  const order: string[] = [];
  assert.deepEqual(await relaunchEverything(PHONE, { self: self({ ok: true }, order) }), { ok: true });
  assert.deepEqual(order, ['daemon:phone']);
});

test('a window too old to be relaunched from here: the daemon relaunches and the reply names the version the window keeps', async (t) => {
  await fleet(t, { build: '0.5.497', handlers: {} });
  const r = await relaunchEverything(PHONE, { self: self({ ok: true }) });
  assert.equal(r.ok, true);
  assert.equal(r.window?.version, '0.5.497');
  assert.match(r.warning ?? '', /fenêtre.*v0\.5\.497/);
  assert.match(r.warning ?? '', /sur l’ordinateur/);
});

test('a window that refuses says why, with its version', async (t) => {
  await fleet(t, { build: '0.5.498', handlers: windowSaying({ ok: false, code: 'not-executable', error: 'l’app installée est introuvable' }).handlers });
  const r = await relaunchEverything(PHONE, { self: self({ ok: true }) });
  assert.equal(r.ok, true);
  assert.match(r.warning ?? '', /v0\.5\.498.*introuvable/);
});

test('a window that does not answer in time is reported, and the daemon still relaunches', async (t) => {
  await fleet(t, { build: '0.5.498', handlers: { [WINDOW_RELAUNCH_METHOD]: () => new Promise(() => {}) } });
  const order: string[] = [];
  const r = await relaunchEverything(CLI, { self: self({ ok: true }, order), askTimeoutMs: 100 });
  assert.equal(r.ok, true);
  assert.match(r.warning ?? '', /v0\.5\.498.*ne répond pas/);
  assert.deepEqual(order, ['daemon:cli']);
});

test('CLI, daemon already current, window old: the window relaunches and that is a success', async (t) => {
  const w = windowSaying({ ok: true });
  await fleet(t, { build: '0.5.497', handlers: w.handlers });
  assert.deepEqual(await relaunchEverything(CLI, { self: self(NO_UPDATE) }), { ok: true });
  assert.deepEqual(w.seen, [{ requireUpdate: true, by: 'cli' }]);
});

test('CLI, daemon current, window kept: a refusal that names the window’s version', async (t) => {
  await fleet(t, { build: '0.5.497', handlers: {} });
  const r = await relaunchEverything(CLI, { self: self(NO_UPDATE) });
  assert.equal(r.ok, false);
  assert.match(r.error ?? '', /v0\.5\.497/);
});

test('CLI, both current: the daemon’s own refusal, no warning', async (t) => {
  await fleet(t, { build: '0.5.900', handlers: windowSaying(NO_UPDATE).handlers });
  assert.deepEqual(await relaunchEverything(CLI, { self: self(NO_UPDATE) }), NO_UPDATE);
});

test('CLI, window current, daemon old: success, nothing to warn about', async (t) => {
  await fleet(t, { build: '0.5.900', handlers: windowSaying(NO_UPDATE).handlers });
  assert.deepEqual(await relaunchEverything(CLI, { self: self({ ok: true }) }), { ok: true });
});

test('the running versions: the daemon’s and the window’s; no window = null', async (t) => {
  await fleet(t, { build: '0.5.497', handlers: {} });
  assert.deepEqual(runningVersions('0.5.900'), { daemon: '0.5.900', window: '0.5.497' });
  bindAttachedWindow(() => null);
  assert.deepEqual(runningVersions('0.5.900'), { daemon: '0.5.900', window: null });
});
