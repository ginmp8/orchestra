// « T'attend » on the phone (#1141), end to end minus the browser engine: the REAL page scripts (APP_JS + CONVERSATION_JS, one
// context, the live stream included) → the REAL phone server process → fd 3 → main's REAL handlers, wait store, live feed and « seen ».
// Faked: the DOM, and what main reaches into the app for (feature-remote-testkit.ts).

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { APP_JS } from './page.ts';
import { CONVERSATION_CSS, CONVERSATION_JS } from './conversation.ts';
import { counted, fakeApp, startPhoneHost, type FakeApp, type PhoneHost } from '../main/feature-remote-testkit.ts';
import type { HumanWait } from '../shared/human-waits.ts';

const TOKEN = 't'.repeat(43);
const HOUR = 3_600_000;

class El {
  tag: string;
  className = '';
  type = '';
  dataset: Record<string, string> = {};
  children: El[] = [];
  parent: El | null = null;
  hidden = false;
  checked = false;
  disabled = false;
  value = '';
  attrs: Record<string, string> = {};
  style: Record<string, unknown> = { setProperty() {} };
  on: Record<string, ((e: unknown) => void)[]> = {};
  private own = '';
  constructor(tag = 'div') { this.tag = tag; }
  get textContent(): string { return this.own + this.children.map((c) => c.textContent).join(''); }
  set textContent(v: string) { this.own = String(v); this.children = []; }
  appendChild(c: El): El { c.parent = this; this.children.push(c); return c; }
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  addEventListener(t: string, h: (e: unknown) => void): void { (this.on[t] ??= []).push(h); }
  fire(type: string): void { for (const h of this.on[type] ?? []) h({ type, preventDefault() {}, stopPropagation() {} }); }
  /** A tap: a submit button also submits its form. */
  click(): void {
    if (this.disabled) return;
    this.fire('click');
    if (this.type !== 'submit') return;
    let p = this.parent;
    while (p && p.tag !== 'form') p = p.parent;
    p?.fire('submit');
  }
  has(cls: string): boolean { return this.className.split(/\s+/).includes(cls); }
  querySelectorAll(sel: string): El[] {
    const out: El[] = [];
    const walk = (e: El): void => {
      for (const c of e.children) {
        if (sel.startsWith('.') ? c.has(sel.slice(1)) : c.tag === sel) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): El | null { return this.querySelectorAll(sel)[0] ?? null; }
  get scrollHeight(): number { return 100; }
}

async function until<T>(get: () => T | false | undefined | null, what: string): Promise<T> {
  for (let i = 0; i < 400; i++) {
    const v = get();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.fail(`never happened: ${what}`);
}

/** The phone's page as the browser loads it: both scripts, hash routing, the live stream. */
function openPhone(host: PhoneHost, opts: { wide?: boolean } = {}) {
  const els: Record<string, El> = {};
  const get = (id: string): El => (els[id] ??= new El());
  const onHash: (() => void)[] = [];
  let hash = '';
  let closed = false;
  const timers = new Set<NodeJS.Timeout>();
  const abort = new AbortController();
  const location = {
    pathname: '/',
    get hash() { return hash; },
    set hash(v: string) {
      const next = v && !v.startsWith('#') ? `#${v}` : v;
      if (next === hash) return;
      hash = next;
      setImmediate(() => onHash.forEach((h) => h()));
    },
  };
  const window: Record<string, unknown> = {
    addEventListener: (t: string, h: () => void) => { if (t === 'hashchange') onHash.push(h); },
    matchMedia: (q: string) => ({ matches: /min-width/.test(q) ? !!opts.wide : false }),
  };
  const sandbox: Record<string, unknown> = {
    window,
    location,
    history: { replaceState() {} },
    localStorage: { getItem: () => TOKEN, setItem() {} },
    navigator: { standalone: false },
    document: {
      getElementById: get,
      createElement: (t: string) => new El(t),
      createTextNode: (t: string) => Object.assign(new El('#text'), { textContent: t }),
      createDocumentFragment: () => new El('#frag'),
      addEventListener() {},
      scrollingElement: { scrollTop: 0, scrollHeight: 100, clientHeight: 100 },
      hidden: false,
    },
    Event: class { type: string; constructor(t: string) { this.type = t; } },
    setTimeout: (f: () => void, ms = 0) => { const t = setTimeout(() => { timers.delete(t); if (!closed) f(); }, Math.min(ms, 50)); timers.add(t); return t; },
    clearTimeout: (t: NodeJS.Timeout) => clearTimeout(t),
    setInterval: () => 0,
    clearInterval() {},
    AbortController,
    TextDecoder,
    Date,
    Math,
    fetch: (url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
      closed ? new Promise(() => {}) : url === '/api/stream' ? host.stream(url, abort.signal) : host.fetch(url, init),
  };
  vm.createContext(sandbox);
  vm.runInContext(CONVERSATION_JS, sandbox);
  vm.runInContext(APP_JS, sandbox);
  const list = get('list');
  const waitRows = (): El[] => list.querySelectorAll('.wait');
  const text = (row: El, cls: string): string | undefined => row.querySelector(`.${cls}`)?.textContent;
  return {
    list,
    el: get,
    location,
    waitRows,
    waitIds: () => waitRows().map((r) => r.dataset.wait),
    text,
    headings: () => list.querySelectorAll('h2').map((h) => h.dataset.group),
    close() {
      closed = true;
      abort.abort();
      timers.forEach(clearTimeout);
    },
  };
}

function world(): FakeApp {
  const fake = fakeApp();
  const ws = (id: string, name: string) => ({ id, name, branch: name, status: 'idle', repoPath: '/r', accountId: 'perso', archived: false });
  fake.workspaces = [ws('w1', 'fix-login'), ws('w2', 'write-docs'), ws('w3', 'bump-deps'), ws('w4', 'spawned-helper')];
  Object.assign(fake.workspaces[3], { parentId: 'w3' });
  return fake;
}

/** A phone server over main's real handlers, its wait store emptied; `desktop` = what the computer's window was last pushed. */
async function boot(fake: FakeApp = world()) {
  const host = await startPhoneHost(fake, ['./acces-mobile-feed', './mark-seen']);
  const { initPlatform } = await import('../main/platform/index.ts');
  const pushes: HumanWait[][] = [];
  initPlatform({ broadcast: (channel: string, open: HumanWait[]) => { if (channel === 'human-waits:update') pushes.push(open); } } as never);
  const store = await import('../main/human-waits.ts');
  for (const w of await store.listHumanWaits()) await store.settleHumanWait(w.id, 'answered');
  pushes.length = 0;
  const open = (id: string, workspaceId: string, over: Partial<HumanWait> = {}) =>
    store.openHumanWait({ id, workspaceId, kind: 'words', line: `Valider ${id}`, sure: true, openedAt: Date.now() - HOUR, ...over });
  const openIds = async () => (await store.listHumanWaits()).map((w) => w.id);
  const desktopIds = () => pushes.at(-1)?.map((w) => w.id);
  return { host, fake, store, open, openIds, desktopIds };
}

test('criterion 1: the phone lists every wait of the computer\'s list, in its order, « pas sûr » included, and follows it live', { timeout: 30_000 }, async () => {
  const b = await boot();
  const now = Date.now();
  await b.open('b', 'w2', { openedAt: now - 2 * HOUR, sure: false });
  await b.open('a', 'w1', { openedAt: now - 5 * HOUR, line: 'Répondre SEND OK' });
  await b.open('q', 'w4', { openedAt: now - HOUR, kind: 'formal-question' });
  for (let i = 1; i <= 4; i++) await b.open(`n${i}`, 'w3', { openedAt: now - 60_000 * (10 - i), kind: 'stopped' });
  const phone = openPhone(b.host);
  try {
    await until(() => phone.waitRows().length === 5 && phone.el('live').dataset.live === 'on', 'five rows and a live stream');
    assert.equal(phone.headings()[0], 'T’attend', 'the list opens on it');
    assert.equal(phone.list.querySelector('b')!.textContent, '7', 'the count is every wait');
    const [a, unsure] = phone.waitRows();
    assert.deepEqual([phone.text(a, 'wait-line'), phone.text(a, 'wait-ws'), phone.text(a, 'wait-age')], ['Répondre SEND OK', 'fix-login', '5 h']);
    assert.equal(phone.text(unsure, 'wait-age'), 'pas sûr', 'in place of the age');
    const more = phone.list.querySelector('.wait-more')!.querySelector('button')!;
    assert.equal(more.textContent, 'Voir les 2 autres');
    more.click();
    assert.deepEqual(phone.waitIds(), await b.openIds(), 'every wait, the store\'s order');
    assert.deepEqual(phone.waitIds(), ['a', 'b', 'q', 'n1', 'n2', 'n3', 'n4']);

    await b.open('older', 'w2', { openedAt: now - 9 * HOUR });
    await until(() => phone.waitIds()[0] === 'older', 'a wait opened on the computer shows up on top, with no reload');
    await b.store.settleHumanWait('older', 'answered');
    await until(() => !phone.waitIds().includes('older'), 'and leaves when the computer settles it');
  } finally {
    phone.close();
    b.host.close();
  }
});

test('criterion 2: a tap on a row opens the conversation, and the answer typed there is sent to that agent', { timeout: 30_000 }, async () => {
  const b = await boot();
  await b.open('a', 'w2');
  const phone = openPhone(b.host);
  try {
    await until(() => phone.waitRows().length === 1, 'the row');
    phone.waitRows()[0].click();
    const conv = phone.el('conv');
    await until(() => conv.querySelector('.conv-title')?.textContent === 'write-docs', 'the conversation of the waiting workspace');
    const input = conv.querySelector('.conv-input')!;
    input.value = 'Oui, publie';
    conv.querySelector('.conv-send')!.click();
    await until(() => b.fake.sent.length, 'the answer reaches the agent');
    assert.deepEqual(b.fake.sent, [{ id: 'w2', text: 'Oui, publie' }]);
  } finally {
    phone.close();
    b.host.close();
  }
});

test('criterion 3: « rien à faire » on the phone settles the wait, and counts as one act from the phone', { timeout: 30_000 }, async () => {
  const b = await boot();
  await b.open('a', 'w1');
  await b.open('b', 'w2');
  const phone = openPhone(b.host);
  try {
    await until(() => phone.waitRows().length === 2, 'both rows');
    const button = phone.waitRows()[0].querySelector('.wait-x')!;
    assert.equal(button.textContent, 'Rien à faire');
    button.click();
    await until(() => phone.waitIds().join() === 'b', 'the row leaves the phone');
    assert.deepEqual(await b.openIds(), ['b'], 'settled in the computer\'s store');
    assert.equal(phone.location.hash, '', 'the button does not open the conversation');
    assert.deepEqual(await counted(b.host.home), ['emploi Accès mobile human ok']);
  } finally {
    phone.close();
    b.host.close();
  }
});

test('criterion 3 must-FAIL: only the owner\'s phone can settle a wait', { timeout: 30_000 }, async () => {
  const b = await boot();
  await b.open('a', 'w1');
  try {
    const colleague = { 'Tailscale-User-Login': 'colleague@example.com', Authorization: `Bearer ${TOKEN}` };
    const noToken = { 'Tailscale-User-Login': 'owner@example.com' };
    assert.equal((await b.host.request('POST', '/api/wait-done?wait=a', undefined, colleague)).status, 403);
    assert.equal((await b.host.request('POST', '/api/wait-done?wait=a', undefined, noToken)).status, 401);
    assert.equal((await b.host.request('GET', '/api/wait-done?wait=a')).status, 404, 'a read never settles');
    assert.equal((await b.host.request('POST', '/api/wait-done')).status, 400);
    assert.deepEqual(await b.openIds(), ['a']);
    assert.deepEqual((await b.host.request('POST', '/api/wait-done?wait=a')).body, { ok: true }, 'control: the owner can');
  } finally {
    b.host.close();
  }
});

test('criterion 4: reading on the phone leaves the wait', { timeout: 30_000 }, async () => {
  const fake = world();
  Object.assign(fake.workspaces[0], { autoUnread: true });
  const b = await boot(fake);
  await b.open('a', 'w1');
  const phone = openPhone(b.host);
  try {
    await until(() => phone.waitRows().length === 1, 'the row');
    phone.waitRows()[0].click();
    await until(() => !(b.fake.workspaces[0] as { autoUnread?: boolean }).autoUnread, 'the conversation was read: the unread bell is cleared');
    phone.location.hash = '';
    await until(() => !phone.el('home').hidden && phone.waitRows().length === 1, 'back on the list, the row is still there');
    assert.deepEqual(await b.openIds(), ['a']);
  } finally {
    phone.close();
    b.host.close();
  }
});

test('criterion 5: no section when nothing waits; the wide-screen layout shows it beside the conversation', { timeout: 30_000 }, async () => {
  const b = await boot();
  const phone = openPhone(b.host, { wide: true });
  try {
    await until(() => phone.list.querySelectorAll('h2').length, 'the list is drawn');
    assert.deepEqual(phone.headings(), ['r'], 'nothing waits: no « T\'attend », no empty heading');
    assert.equal(phone.list.querySelector('.waits'), null);
    await until(() => phone.el('live').dataset.live === 'on', 'live');
    await b.open('a', 'w1');
    await until(() => phone.waitRows().length === 1, 'the section appears');
    phone.waitRows()[0].click();
    await until(() => phone.waitRows()[0]?.has('sel'), 'the list stays beside the open conversation, its row marked');
    assert.equal(phone.el('conv').querySelector('.conv-title')!.textContent, 'fix-login');
    // the wide layer keeps the list column on screen and hides nothing of the section
    const layer = CONVERSATION_CSS.slice(CONVERSATION_CSS.indexOf('@media (min-width:900px){'));
    assert.match(layer, /\.v1 #home,\.v1 #home\[hidden\]\{display:flex!important/);
    assert.doesNotMatch(layer, /\.wait[^{]*\{[^}]*display:none/);
    await b.store.settleHumanWait('a', 'answered');
    await until(() => !phone.list.querySelector('.waits'), 'the section goes with the last wait');
    assert.ok(!phone.headings().includes('T’attend'));
  } finally {
    phone.close();
    b.host.close();
  }
});

test('criterion 6 must-FAIL: a wait settled on the phone is not listed on the computer any more', { timeout: 30_000 }, async () => {
  const b = await boot();
  await b.open('a', 'w1');
  const phone = openPhone(b.host);
  try {
    await until(() => phone.waitRows().length === 1, 'the row');
    assert.deepEqual(b.desktopIds(), ['a'], 'control: the computer\'s window lists it');
    phone.waitRows()[0].querySelector('.wait-x')!.click();
    await until(() => b.desktopIds()?.length === 0, 'the computer is pushed an open set without it');
    assert.deepEqual(await b.openIds(), [], 'and its store — what a restarted window reads — no longer holds it');
  } finally {
    phone.close();
    b.host.close();
  }
});
