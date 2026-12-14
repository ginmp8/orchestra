// #899 — the refusal clause of c-secret-stdin through the CLI front: a secret in argv → exit 2, `--stdin` named, NOTHING sent to the host, the value never echoed.
// settings-secret-mutant.test.ts runs THIS file against copies of the sources with the check removed (it must go red there).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runNounCommand } from './settings-cmd.ts';

const PLAIN = 'hunter2-plain-secret-value';
const calls: Array<{ method: string; args: unknown[] }> = [];
const deps = (stdin = '') => ({ readStdin: () => stdin, call: async (method: string, args: unknown[]) => { calls.push({ method, args }); return { ok: true, result: undefined }; } });

test('a secret in argv is refused naming --stdin and is never sent', async () => {
  const cases: Array<['settings' | 'account', string[]]> = [
    ['settings', ['set', 'linear.key', PLAIN]],
    ['settings', ['set', 'slack.bot-token', PLAIN]],
    ['account', ['set-api-key', 'acc1', PLAIN]],
    ['account', ['set-base-url', 'acc1', PLAIN]],
    ['settings', ['set-slack-bot-token', 'bot', PLAIN]],
    ['settings', ['save-linear-key', PLAIN]],
    ['account', ['set-api-key', 'acc1', '--key', PLAIN]],
    ['account', ['set-api-key', 'acc1', `--key=${PLAIN}`]],
    ['account', ['set-api-key', 'acc1', PLAIN, '--stdin']],
    ['settings', ['set', 'linear.key', PLAIN, '--stdin']],
  ];
  for (const [noun, argv] of cases) {
    const r = await runNounCommand(noun, argv, deps(`${PLAIN}\n`));
    assert.equal(r.exit, 2, `${noun} ${argv.join(' ')}`);
    assert.match(r.stderr, /--stdin/);
    assert.ok(!r.stderr.includes(PLAIN) && !r.stdout.includes(PLAIN), 'never echoed');
  }
  assert.deepEqual(calls, [], 'a refused secret reached the host never');
});

test('a secret entry without --stdin is refused too (no value at all is not a way to store one)', async () => {
  for (const [noun, argv] of [['account', ['set-api-key', 'acc1']], ['settings', ['set', 'linear.key']]] as Array<['settings' | 'account', string[]]>) {
    const r = await runNounCommand(noun, argv, deps(`${PLAIN}\n`));
    assert.equal(r.exit, 2, argv.join(' '));
    assert.match(r.stderr, /--stdin/);
  }
  assert.deepEqual(calls, []);
});

test('via --stdin the value goes to the host as the LAST argument and is printed nowhere', async () => {
  const r = await runNounCommand('account', ['set-api-key', 'acc1', '--stdin'], deps(`${PLAIN}\n`));
  assert.equal(r.exit, 0);
  assert.deepEqual(calls, [{ method: 'saveAccountApiKey', args: ['acc1', PLAIN] }]);
  assert.ok(!r.stdout.includes(PLAIN) && !r.stderr.includes(PLAIN));
  calls.length = 0;
});

test('review fixes: a legit account id shaped like a key is fine, a stray flag / key=value never reaches a message or the host', async () => {
  const okId = await runNounCommand('account', ['set-api-key', 'sk-work', '--stdin'], deps(`${PLAIN}\n`));
  assert.equal(okId.exit, 0, okId.stderr);
  calls.length = 0;
  const stray = await runNounCommand('settings', ['set', 'linear.key', '--stdin', '--note=hunter2plain'], deps(`${PLAIN}\n`));
  assert.equal(stray.exit, 2);
  const kv = await runNounCommand('settings', ['set', `linear.key=${PLAIN}`], deps());
  assert.equal(kv.exit, 2);
  assert.ok(!kv.stderr.includes(PLAIN) && !stray.stderr.includes('hunter2plain'));
  assert.deepEqual(calls, []);
});

test('clear verbs forget a stored secret deliberately (an empty stdin never does)', async () => {
  calls.length = 0;
  assert.equal((await runNounCommand('account', ['clear-base-url', 'acc1'], deps())).exit, 0);
  assert.equal((await runNounCommand('settings', ['clear', 'slack.bot-token'], deps())).exit, 0);
  assert.equal((await runNounCommand('settings', ['clear', 'linear.key'], deps())).exit, 0);
  assert.equal((await runNounCommand('settings', ['clear', 'bloc-html'], deps())).exit, 2);
  assert.deepEqual(calls, [
    { method: 'saveAccountBaseUrl', args: ['acc1', ''] },
    { method: 'setSlackBotToken', args: ['bot', ''] },
    { method: 'clearLinearKey', args: [] },
  ]);
  calls.length = 0;
});
