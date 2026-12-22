// #1047: what the phone does, counted — from the phone's HTTP requests (or its page script) to the feature store's records.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { counted, fakeApp, startPhoneHost, type PhoneHost } from './feature-remote-testkit.ts';
import { CONVERSATION_JS } from '../acces-mobile/conversation.ts';
import { buildFeatureReport } from '../shared/feature-report.ts';
import { FEATURE_CATALOGUE } from '../shared/feature-catalogue.ts';
import { readFeatureRows } from './feature-store.ts';
import { createRewindAbandons } from './feature-remote.ts';
import { MOBILE_ATTACH_MAX_BODY } from '../shared/acces-mobile-conversation.ts';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';

const settle = (ms = 150): Promise<void> => new Promise((r) => setTimeout(r, ms));
const REWIND = '22222222-2222-4222-8222-222222222222';

test('criterion 1: a message sent from the phone is one emploi of « send a message » and one of Accès mobile, source human', { timeout: 30_000 }, async () => {
  const h = await startPhoneHost();
  try {
    const res = await h.request('POST', '/api/send?id=w1', { text: 'Bonjour' });
    assert.deepEqual(res.body, { ok: true });
    assert.deepEqual(h.fake.sent, [{ id: 'w1', text: 'Bonjour' }]);
    assert.deepEqual(await counted(h.home), ['emploi Accès mobile human ok', 'emploi Send a message human ok']);
    // …and the report `orchestra feature report` prints shows it under both features.
    const report = buildFeatureReport(readFeatureRows(h.home, Date.now()), FEATURE_CATALOGUE, Date.now());
    for (const id of ['send-message', 'mobile-access']) {
      const f = report.features.find((x) => x.id === id)!;
      assert.equal(f.windows[7].ok, 1, id);
      assert.equal(f.windows[7].bySource.human.ok, 1, id);
      assert.ok(f.countedSince, id);
    }
  } finally {
    h.close();
  }
});

test('criterion 3 (phone): the stream, list refreshes and reads add nothing', { timeout: 30_000 }, async () => {
  const h = await startPhoneHost();
  try {
    for (const p of ['/api/workspaces', '/api/repos', '/api/conversation?id=w1', '/api/skills?id=w1', '/api/workspaces']) {
      assert.equal((await h.request('GET', p)).status, 200, p);
    }
    assert.equal((await h.request('POST', '/api/seen?id=w1')).status, 200);
    const streamed = await new Promise<string>((resolve) => {
      void h.fetch('/api/stream').then(() => resolve('closed'), () => resolve('error'));
      setTimeout(() => resolve('open'), 500);
    });
    assert.equal(streamed, 'open', 'the stream was really open');
    assert.deepEqual(await counted(h.home), []);
    await h.request('POST', '/api/send?id=w1', { text: 'control' });
    assert.equal((await counted(h.home)).length, 2, 'control: the same harness does record an act');
  } finally {
    h.close();
  }
});

/** The phone's real page script, its `fetch` wired to the real server: the DOM keeps its children so a button can be tapped. */
class El {
  tag: string;
  className = '';
  dataset: Record<string, string> = {};
  children: El[] = [];
  hidden = false;
  value = '';
  disabled = false;
  style: Record<string, string> = {};
  on: Record<string, ((e: unknown) => void)[]> = {};
  private own = '';
  constructor(tag = 'div') {
    this.tag = tag;
  }
  get textContent(): string {
    return this.own + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this.own = String(v);
    this.children = [];
  }
  appendChild(c: El): El {
    this.children.push(c);
    return c;
  }
  setAttribute(): void {}
  addEventListener(t: string, h: (e: unknown) => void): void {
    (this.on[t] ??= []).push(h);
  }
  dispatchEvent(e: { type: string }): void {
    (this.on[e.type] ?? []).forEach((h) => h(e));
  }
  click(): void {
    if (!this.disabled) this.dispatchEvent({ type: 'click' });
  }
  querySelectorAll(sel: string): El[] {
    const out: El[] = [];
    const walk = (e: El): void => {
      for (const c of e.children) {
        if (sel.startsWith('.') ? c.className.split(/\s+/).includes(sel.slice(1)) : c.tag === sel) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): El | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  get scrollHeight(): number {
    return 100;
  }
}

function openPage(h: PhoneHost): { root: El; api: { open(id: string, row: unknown, n: number): void; close(): void } } {
  const root = new El();
  const sandbox: Record<string, unknown> = {
    window: {},
    document: {
      getElementById: (n: string) => (n === 'conv' ? root : new El()),
      createElement: (t: string) => new El(t),
      createTextNode: (t: string) => Object.assign(new El('#text'), { textContent: t }),
      createDocumentFragment: () => new El('#frag'),
      addEventListener() {},
      scrollingElement: { scrollTop: 0, scrollHeight: 100, clientHeight: 100 },
      hidden: false,
    },
    localStorage: { getItem: () => 't'.repeat(43), setItem() {} },
    location: { hash: '#w=w1' },
    Event: class {
      type: string;
      constructor(t: string) {
        this.type = t;
      }
    },
    setTimeout: (f: () => void) => setImmediate(f),
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    AbortController,
    TextDecoder,
    Date,
    Math,
    fetch: (url: string, init: { method?: string; headers?: Record<string, string>; body?: string }) => (url === '/api/stream' ? new Promise(() => {}) : h.fetch(url, init)),
  };
  vm.runInNewContext(CONVERSATION_JS, sandbox);
  const api = (sandbox.window as { OrchestraConversation: { open(id: string, row: unknown, n: number): void; close(): void } }).OrchestraConversation;
  api.open('w1', { name: 'w1' }, 0);
  return { root, api };
}

async function tap(root: El, selector: string, index = -1): Promise<void> {
  for (let i = 0; i < 100 && !root.querySelectorAll(selector).length; i++) await settle(20);
  const hits = root.querySelectorAll(selector);
  assert.ok(hits.length, `${selector} is on the page`);
  hits.at(index)!.click();
  await settle();
}

test('criterion 4: a Rewind previewed on the phone then not applied is an abandon', { timeout: 30_000 }, async () => {
  const h = await startPhoneHost();
  try {
    const { root } = openPage(h);
    await tap(root, '.msg-rw'); // « ↺ Revenir ici » on the last turn: the files preview
    assert.deepEqual(await counted(h.home), [], 'the preview alone is nothing yet');
    await tap(root, '.rw-cancel');
    assert.deepEqual(await counted(h.home), ['abandon Rewind human']);
    assert.deepEqual(h.fake.rewinds, []);
  } finally {
    h.close();
  }
});

test('criterion 4: leaving the conversation with the confirmation open is an abandon too', { timeout: 30_000 }, async () => {
  const h = await startPhoneHost();
  try {
    const { root, api } = openPage(h);
    await tap(root, '.msg-rw');
    api.close();
    await settle();
    assert.deepEqual(await counted(h.home), ['abandon Rewind human']);
  } finally {
    h.close();
  }
});

test('criterion 4 must-FAIL: a previewed Rewind that IS applied is one emploi, no abandon', { timeout: 30_000 }, async () => {
  const h = await startPhoneHost();
  try {
    const { root, api } = openPage(h);
    await tap(root, '.msg-rw');
    await tap(root, '.rw-go');
    api.close();
    await settle();
    assert.deepEqual(h.fake.rewinds, [REWIND]);
    assert.deepEqual(await counted(h.home), ['emploi Accès mobile human ok', 'emploi Rewind human ok']);
  } finally {
    h.close();
  }
});

test('a preview nobody answers (page killed) becomes an abandon after the delay', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'feature-remote-expiry-'));
  try {
    const rewinds = createRewindAbandons(() => home, 20);
    rewinds.previewed('w1', REWIND);
    assert.deepEqual(await counted(home), []);
    await settle(80);
    assert.deepEqual(await counted(home), ['abandon Rewind human']);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('criterion 5 (phone): a refused operation and a failed one are counted as such', { timeout: 30_000 }, async () => {
  const fake = fakeApp();
  const h = await startPhoneHost(fake);
  try {
    assert.equal((await h.request('POST', '/api/send?id=gone', { text: 'x' })).body.ok, false);
    assert.deepEqual(await counted(h.home), ['emploi Accès mobile human refused', 'emploi Send a message human refused']);
    fake.send = () => {
      throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }); // something broke
    };
    assert.equal((await h.request('POST', '/api/send?id=w1', { text: 'x' })).body.ok, false);
    assert.deepEqual((await counted(h.home)).filter((l) => l.endsWith('failed')), ['emploi Accès mobile human failed', 'emploi Send a message human failed']);
    fake.answer = () => ({ ok: false, error: 'already answered' });
    await h.request('POST', '/api/answer?id=w1&request=req-1', { answers: { q: ['a'] } });
    assert.ok((await counted(h.home)).includes('emploi Answer questions and permissions human refused'));
    fake.spawn = () => ({ ok: false, error: 'spawn ENOENT', failed: true });
    await h.request('POST', '/api/launch', { repoPath: '/r', prompt: 'go', requestId: 'req-launch-000000001' });
    assert.ok((await counted(h.home)).includes('emploi Create a workspace human failed'));
    // The same throw as a plain Error is the product saying no (#1045's rule): refused.
    fake.send = () => {
      throw new Error('the run is paused');
    };
    await h.request('POST', '/api/send?id=w1', { text: 'x' });
    assert.equal((await counted(h.home)).filter((l) => l === 'emploi Send a message human refused').length, 2);
  } finally {
    h.close();
  }
});

test('a launch repeated under the same request id is one emploi', { timeout: 30_000 }, async () => {
  const h = await startPhoneHost();
  try {
    const launch = { repoPath: '/r', prompt: 'go', requestId: 'req-launch-000000002' };
    assert.equal((await h.request('POST', '/api/launch', launch)).body.ok, true);
    assert.equal((await h.request('POST', '/api/launch', launch)).body.ok, true);
    assert.deepEqual(await counted(h.home), ['emploi Accès mobile human ok', 'emploi Create a workspace human ok']);
  } finally {
    h.close();
  }
});

test('criterion 5 (phone): a Rewind preview main refuses is a refused Rewind, and no abandon', { timeout: 30_000 }, async () => {
  const h = await startPhoneHost();
  try {
    const res = await h.request('POST', '/api/rewind-preview?id=w1&rewind=33333333-3333-4333-8333-333333333333');
    assert.equal(res.body.ok, false);
    await h.request('POST', '/api/rewind-cancel?id=w1&rewind=33333333-3333-4333-8333-333333333333');
    assert.deepEqual(await counted(h.home), ['emploi Accès mobile human refused', 'emploi Rewind human refused']);
  } finally {
    h.close();
  }
});

test('criterion 5 (phone): an 11th launch in a minute, refused by the phone server itself, is a refused operation', { timeout: 60_000 }, async () => {
  const h = await startPhoneHost();
  try {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await h.request('POST', '/api/launch', { repoPath: '/r', prompt: `go ${i}`, requestId: `req-launch-rate-${String(i).padStart(4, '0')}` })).status);
    assert.deepEqual(statuses.slice(-2), [200, 429]);
    await settle();
    assert.deepEqual((await counted(h.home)).filter((l) => l.endsWith('refused')), ['emploi Accès mobile human refused', 'emploi Create a workspace human refused']);
  } finally {
    h.close();
  }
});

test('criterion 5 (phone): the server’s size and shape refusals are refused operations; a request without the token counts nothing', { timeout: 60_000 }, async () => {
  const h = await startPhoneHost();
  const refusedSends = async (): Promise<number> => (await counted(h.home)).filter((l) => l === 'emploi Send a message human refused').length;
  try {
    const stranger = { 'Tailscale-User-Login': 'owner@example.com', Authorization: `Bearer ${'n'.repeat(43)}` };
    assert.equal((await h.request('POST', '/api/send?id=w1', { text: '' }, stranger)).status, 401);
    await settle();
    assert.deepEqual(await counted(h.home), []);
    assert.equal((await h.request('POST', '/api/send?id=w1', { text: '' })).status, 400);
    await settle();
    assert.equal(await refusedSends(), 1, 'shape');
    assert.equal((await h.request('POST', '/api/send?id=w1', { text: 'x'.repeat(MOBILE_ATTACH_MAX_BODY) })).status, 413);
    await settle();
    assert.equal(await refusedSends(), 2, 'size');
    assert.deepEqual(h.fake.sent, []);
  } finally {
    h.close();
  }
});

test('criterion 5 (phone): a fifth send while four wait on the app is refused (too many writes) and counted', { timeout: 60_000 }, async () => {
  const fake = fakeApp();
  let release = (): void => {};
  const held = new Promise<void>((r) => (release = r));
  fake.send = () => held;
  const h = await startPhoneHost(fake);
  try {
    const waiting = [1, 2, 3, 4].map((n) => h.request('POST', '/api/send?id=w1', { text: `m${n}` }));
    await settle(400);
    assert.equal((await h.request('POST', '/api/send?id=w1', { text: 'm5' })).status, 429);
    await settle();
    assert.deepEqual(await counted(h.home), ['emploi Accès mobile human refused', 'emploi Send a message human refused']);
    release();
    await Promise.all(waiting);
  } finally {
    release();
    h.close();
  }
});
