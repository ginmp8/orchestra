import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FRONTEND_ONLY_COMMANDS, HOST_API_METHODS } from './host-api-split.ts';

const callable = (m: string): boolean => HOST_API_METHODS.includes(m) || m in FRONTEND_ONLY_COMMANDS;
import { SETTINGS_KEYS, buildSetArgs, displaySettingValue, findSettingsKey, parseSettingValue, readSettingValue } from './cli-settings-keys.ts';
import { SETTINGS_ACCOUNT_REGISTRY_ENTRIES, SETTINGS_READS_OWNED_BY_901 } from './cli-registry-settings.ts';
import { refuseArgvSecret } from './cli-secret-args.ts';

test('every key names real host or window methods, registered as entries, with unique names', () => {
  assert.equal(new Set(SETTINGS_KEYS.map((k) => k.key)).size, SETTINGS_KEYS.length);
  const entries = new Set([...SETTINGS_ACCOUNT_REGISTRY_ENTRIES.map((e) => e.method), ...SETTINGS_READS_OWNED_BY_901]); // the two reads are #901's entries (open point 6)
  for (const k of SETTINGS_KEYS) for (const m of [k.getMethod, k.setMethod]) if (m) { assert.ok(callable(m), m); assert.ok(entries.has(m), m); }
});

test('registry entries: methods are host or window methods, (noun, verb) unique, a secret entry is a write or a check, secret last-arg convention', () => {
  const seen = new Set<string>();
  for (const e of SETTINGS_ACCOUNT_REGISTRY_ENTRIES) {
    assert.ok(callable(e.method), e.method);
    assert.ok(!seen.has(`${e.noun} ${e.verb}`), `${e.noun} ${e.verb} twice`);
    seen.add(`${e.noun} ${e.verb}`);
    if (e.secret) assert.ok(e.args.length > 0 && e.args.every((a) => a.positional));
  }
  for (const m of ['saveLinearKey', 'checkLinearKey', 'saveAccountApiKey', 'saveAccountBaseUrl', 'setSlackBotToken']) assert.equal(SETTINGS_ACCOUNT_REGISTRY_ENTRIES.find((e) => e.method === m)?.secret, true, m);
  for (const k of SETTINGS_KEYS.filter((x) => x.secret)) assert.equal(SETTINGS_ACCOUNT_REGISTRY_ENTRIES.find((e) => e.method === k.setMethod)?.secret, true, `${k.key} writes through a secret entry`);
});

test('parseSettingValue: types, bounds, enums; a refusal names the key and the type, never a secret', () => {
  const k = (name: string) => findSettingsKey(name)!;
  assert.deepEqual(parseSettingValue(k('bloc-html'), 'on'), { ok: true, value: true });
  assert.deepEqual(parseSettingValue(k('vague.asleep-min'), '30'), { ok: true, value: 30 });
  for (const bad of ['0', '1441', '7.5', 'x', '']) assert.equal(parseSettingValue(k('vague.asleep-min'), bad).ok, false, bad);
  assert.match((parseSettingValue(k('effort.workspace'), 'huge') as { error: string }).error, /effort\.workspace is a enum/);
  assert.equal(parseSettingValue(k('effort.workspace'), 'default').ok, true);
  assert.equal(parseSettingValue(k('memory-guard.admission-gb'), '2.5').ok, true);
  assert.equal(parseSettingValue(k('model.workspace'), 'bad model!').ok, false);
  const s = parseSettingValue(k('linear.key'), 'lin_api_xyz');
  assert.deepEqual(s, { ok: true, value: 'lin_api_xyz' });
});

test('buildSetArgs / readSettingValue / displaySettingValue', () => {
  const k = (name: string) => findSettingsKey(name)!;
  assert.deepEqual(buildSetArgs(k('model.spawned'), 'x', null), [{ spawned: 'x' }]);
  assert.deepEqual(buildSetArgs(k('bloc-html'), false, null), [false]);
  assert.deepEqual(buildSetArgs(k('slack.bot-token'), 'xoxb-1', null), ['bot', 'xoxb-1']);
  assert.deepEqual(buildSetArgs(k('vague.human-min'), 20, { asleepMin: 10, humanMin: 15 }), [{ asleepMin: 10, humanMin: 20 }]);
  assert.equal(readSettingValue(k('acces-mobile.serve-port'), { settings: { servePort: 8445 } }), 8445);
  assert.equal(displaySettingValue(k('slack.bot-token'), true), 'stored');
  assert.equal(displaySettingValue(k('slack.app-token'), false), 'not set');
  assert.equal(displaySettingValue(k('linear.key'), 'none'), 'not set');
  assert.equal(displaySettingValue(k('bloc-html'), true), 'true');
});

test('refuseArgvSecret: an entry with no secret is never refused; a secret entry needs --stdin and no value argument', () => {
  const plain = { secret: false, args: [{ name: 'account', positional: true }] };
  assert.equal(refuseArgvSecret(plain, ['whatever']), null);
  const sec = { secret: true, noun: 'account', verb: 'set-api-key', args: [{ name: 'account', positional: true }, { name: 'key', positional: true }] };
  assert.equal(refuseArgvSecret(sec, ['acc', '--stdin']), null);
  assert.match(refuseArgvSecret(sec, ['acc', 'v']) ?? '', /--stdin/);
  assert.match(refuseArgvSecret(sec, ['acc', '--key', 'v']) ?? '', /--stdin/);
  assert.match(refuseArgvSecret(sec, ['acc']) ?? '', /--stdin/);
  assert.ok(!(refuseArgvSecret(sec, ['acc', 'topsecretvalue']) ?? '').includes('topsecretvalue'));
});
