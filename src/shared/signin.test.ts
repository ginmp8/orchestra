// #1163 — the pure rules of the connexion assistée: which pages an item may be filled on, what `op` said, what gets scrubbed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyOpFailure, parseAccounts, parseItems, parseSecrets, pickNamed, SecretScrubber, SIGNIN_EXIT, urlMatchesPage, REDACTED } from './signin.ts';
import { prepareBrowserCommand } from './browser-cli.ts';

test('#1163 an item is filled on its own host and sub-domains, never on another website', () => {
  const ok = (item: string, page: string): void => assert.equal(urlMatchesPage(item, page), true, `${item} on ${page}`);
  const no = (item: string, page: string): void => assert.equal(urlMatchesPage(item, page), false, `${item} on ${page}`);
  ok('example.com', 'https://example.com/login');
  ok('https://www.example.com/', 'https://example.com/login');
  ok('https://example.com', 'https://accounts.example.com/x');
  ok('http://127.0.0.1:3000/', 'http://127.0.0.1:3000/login');
  no('https://example.com', 'https://example.com.evil.io/');
  no('https://example.com', 'https://evilexample.com/');
  no('https://accounts.example.com', 'https://example.com/');
  no('https://accounts.example.com', 'https://login.example.com/');
  no('https://example.com', 'http://example.com/'); // saved for https, never sent in clear
  no('https://com', 'https://example.com/');
  no('http://127.0.0.1:3000', 'http://127.0.0.1:4000/');
  no('http://127.0.0.1', 'http://127.0.0.1:4000/'); // a local address names its port
  no('http://127.0.0.1:3000', 'http://localhost:3000/');
  no('https://example.com:8443', 'https://example.com/');
  no('https://example.com', 'about:blank');
  no('https://example.com', 'data:text/html,example.com');
  no('ssh://example.com', 'https://example.com/');
});

test('#1163 op JSON: accounts, items with a website, and the secret fields', () => {
  const accounts = parseAccounts(JSON.stringify([{ url: 'my.1password.com', email: 'a@x.io', user_uuid: 'U1' }, { email: 'bad', user_uuid: "x'; rm -rf" }]));
  assert.deepEqual(accounts, [{ id: 'U1', label: 'a@x.io · my.1password.com' }]);
  const items = parseItems(JSON.stringify([{ id: 'i1', title: 'T', additional_information: 'bob', urls: [{ href: 'https://example.com' }] }, { id: 'i2', title: 'no url' }]), accounts[0]!);
  assert.deepEqual(items.map((i) => [i.id, i.username, i.accountId]), [['i1', 'bob', 'U1']]);
  const s = parseSecrets(JSON.stringify({ fields: [{ purpose: 'USERNAME', value: 'bob' }, { purpose: 'PASSWORD', value: 'pw' }, { type: 'OTP', totp: '1' }] }));
  assert.deepEqual(s, { username: 'bob', password: 'pw', hasOtp: true });
  assert.equal(pickNamed(items, 'i1').length, 1);
  assert.equal(pickNamed(items, 't').length, 1);
  assert.equal(pickNamed(items, 'zz').length, 0);
});

test('#1163 each way op fails has its own outcome and exit code', () => {
  assert.equal(classifyOpFailure('[ERROR] 2026/12/25 10:00:00 authorization prompt dismissed, please try again').status, 'refused');
  assert.equal(classifyOpFailure('[ERROR] 2026/12/25 10:00:00 authorization timeout').status, 'timeout');
  assert.equal(classifyOpFailure('[ERROR] 2026/12/25 10:00:00 account is not signed in').status, 'locked');
  assert.equal(classifyOpFailure('[ERROR] 2026/12/25 10:00:00 1Password CLI couldn’t connect to the 1Password desktop app').status, 'locked');
  assert.equal(classifyOpFailure('[ERROR] boom').status, 'op-failed');
  const codes = Object.values(SIGNIN_EXIT);
  assert.equal(new Set(codes).size, codes.length);
  assert.equal(SIGNIN_EXIT['signed-in'], 0);
});

test('#1163 the scrubber removes a secret in every form it travels in, and leaves look-alikes alone', () => {
  const s = new SecretScrubber();
  assert.equal(s.value('nothing yet'), 'nothing yet');
  const pw = 'p@ss w&rd="x"';
  s.add(pw);
  s.add('482913');
  const forms = [pw, encodeURIComponent(pw), new URLSearchParams({ p: pw }).toString(), JSON.stringify({ p: pw })];
  for (const f of forms) assert.ok(s.text(f).includes(REDACTED), f);
  const msg = {
    method: 'Network.requestWillBeSent',
    params: { request: { postData: new URLSearchParams({ p: pw, code: '482913' }).toString(), postDataEntries: [{ bytes: Buffer.from(`p=${encodeURIComponent(pw)}`).toString('base64') }] } },
    body: { body: Buffer.from(pw).toString('base64'), base64Encoded: true },
    id: 'x482913y',
  };
  const out = s.value(msg);
  const flat = JSON.stringify(out) + Buffer.from(out.params.request.postDataEntries[0]!.bytes, 'base64').toString() + Buffer.from(out.body.body, 'base64').toString();
  assert.ok(!flat.includes(encodeURIComponent(pw)) && !flat.includes(pw), flat);
  assert.ok(!out.params.request.postData.includes('482913'));
  assert.equal(out.id, 'x482913y', 'a short code inside a longer id is not touched');
  assert.equal(msg.params.request.postData.includes('482913'), true, 'the original message is untouched');
});

test('#1163 `orchestra browser sign-in` is Orchestra’s own command: its flags only', () => {
  const plan = (argv: string[]) => prepareBrowserCommand(argv, '/w');
  assert.deepEqual(plan(['sign-in']), { ok: true, args: ['sign-in'], refs: [], signIn: { json: false } });
  const named = plan(['--json', 'sign-in', '--item', 'abc']);
  assert.deepEqual(named.ok && named.signIn, { item: 'abc', json: true });
  const eq = plan(['sign-in', '--item=My Site']);
  assert.deepEqual(eq.ok && eq.signIn, { item: 'My Site', json: false });
  for (const bad of [['sign-in', '--session', 'x'], ['sign-in', '--item'], ['sign-in', '--item', '--cdp'], ['sign-in', 'extra'], ['sign-in', '--item', 'a', '--item', 'b']]) assert.equal(plan(bad).ok, false, bad.join(' '));
});
