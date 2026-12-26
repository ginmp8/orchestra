// #1163 — the connexion assistée's flow against a scripted page, and the in-page guard the rig cannot time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConnexionAssistee, type SignInPage, type SignInRequest } from './signin.ts';
import { PAGE_AGENT, type FieldKind, type PageFill, type PageProbe } from './signin-page.ts';

const SITE = 'https://app.example.test/login';
const ITEM = { id: 'item1', title: 'Fixture', additional_information: 'alice', urls: [{ href: SITE }] };
const probeOf = (kinds: FieldKind[]): PageProbe => ({ href: SITE, origin: 'https://app.example.test', kinds, notSignIn: false });

/** A flow with a fake `op` and a page whose probes `look` scripts from the number of fills so far. */
function flow(look: (fills: number) => PageProbe, accounts = ['work']) {
  let clock = 0;
  const fills: string[][] = [];
  const esc = (t: string) => t.replace(/[[\]{}]/g, '\x1b[1m$&\x1b[0m'); // the real op colours its JSON on a terminal
  const terminal = {
    run: async (_bin: string, args: string[]) => {
      const ok = (stdout: unknown) => ({ code: 0, stdout: args.includes('--no-color') ? JSON.stringify(stdout) : esc(JSON.stringify(stdout)), stderr: '' });
      if (args[0] === 'account') return ok(accounts.map((a) => ({ account_uuid: a, email: `${a}@example.test` })));
      if (args[0] === 'item' && args[1] === 'list') return args.includes('broken') ? { code: 1, stdout: '', stderr: 'boom' } : ok([ITEM]);
      return ok({ fields: [{ purpose: 'USERNAME', value: 'alice' }, { purpose: 'PASSWORD', value: 'hunter2-hunter2' }] });
    },
  };
  const assistee = new ConnexionAssistee({
    opBin: () => '/fake/op',
    terminal,
    secret: () => {},
    notify: () => {},
    approvalMs: 1000,
    now: () => clock,
    sleep: (ms) => new Promise((r) => { clock += ms; setImmediate(r); }),
  });
  const page: SignInPage = {
    loading: () => false,
    run: async (code) => {
      const cmd = JSON.parse(code.slice(code.lastIndexOf('})(') + 3, -1)) as { op: string; values?: Record<string, string> };
      if (cmd.op === 'fill') {
        fills.push(Object.keys(cmd.values!));
        return { filled: Object.keys(cmd.values!) as FieldKind[] } satisfies PageFill;
      }
      return cmd.op === 'probe' ? look(fills.length) : true;
    },
  };
  const req: SignInRequest = { wsId: 'w', wsName: 'w', page: async () => ({ page, done: () => {} }) };
  return { assistee, req, fills };
}

test('a page that cannot be read after the submit ends the request and frees the queue', { timeout: 20_000 }, async () => {
  let reads = 0;
  const f = flow((fills) => {
    if (!fills) return probeOf(['username', 'password']);
    if (reads++ === 0) return probeOf([]);
    throw new Error('the browser tab was closed');
  });
  const out = await f.assistee.request(f.req);
  assert.equal(out.status, 'rejected');
  assert.match(out.message, /could not be read/);
  const next = await f.assistee.request({ ...f.req, page: async () => null });
  assert.equal(next.status, 'no-field');
});

test('a lone e-mail field on the page after the password is another form: signed in, not filled', { timeout: 20_000 }, async () => {
  const f = flow((fills) => probeOf(fills ? ['username'] : ['password']));
  const out = await f.assistee.request(f.req);
  assert.equal(out.status, 'signed-in', out.message);
  assert.deepEqual(f.fills, [['password']]);
});

test('a code the item does not hold, asked after the password was sent, is not « no field »', { timeout: 20_000 }, async () => {
  const f = flow((fills) => probeOf(fills ? ['otp'] : ['username', 'password']));
  const out = await f.assistee.request(f.req);
  assert.equal(out.status, 'rejected', out.message);
  assert.match(out.message, /username, password filled and submitted; the site now asks for one-time code .* do not sign in again/);
  assert.equal(f.fills.length, 1);
});

test('an account that could not be searched is named in the answer', { timeout: 20_000 }, async () => {
  const f = flow((fills) => probeOf(fills ? [] : ['username', 'password']), ['broken', 'work']);
  const out = await f.assistee.request(f.req);
  assert.equal(out.status, 'signed-in', out.message);
  assert.match(out.message, /account broken@example\.test could not be searched/);
});

test('the fill script writes nothing once the document left the checked origin', () => {
  const written: string[] = [];
  class Input {
    set value(v: string) { written.push(v); }
    get value() { return ''; }
  }
  const input = Object.assign(new Input(), {
    tagName: 'INPUT', type: 'password', disabled: false, readOnly: false, name: '', id: '', placeholder: '', labels: null, form: null,
    getAttribute: () => null, getBoundingClientRect: () => ({ width: 100, height: 20 }), focus: () => {}, dispatchEvent: () => true,
  });
  const document = { querySelectorAll: (sel: string) => (sel === '*' ? [input] : []) };
  const style = () => ({ visibility: 'visible', display: 'block', opacity: '1' });
  const at = (host: string): ((cmd: unknown) => PageFill) =>
    new Function('location', 'document', 'getComputedStyle', 'HTMLInputElement', 'Event', 'KeyboardEvent', `return (${PAGE_AGENT});`)({ protocol: 'https:', host, href: `https://${host}/` }, document, style, Input, class {}, class {}) as (cmd: unknown) => PageFill;
  const cmd = { op: 'fill', origin: 'https://app.example.test', values: { password: 'hunter2' } };
  assert.deepEqual(at('evil.example.test')(cmd), { moved: true, filled: [] });
  assert.deepEqual(written, []);
  assert.deepEqual(at('app.example.test')(cmd).filled, ['password']);
  assert.deepEqual(written, ['hunter2']);
});
