import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SETTINGS_GROUPS, countLabel, linearKeyLabel, onOff } from './settings-menu.ts';

const items = SETTINGS_GROUPS.flatMap((g) => [...g.items]);
const menu = readFileSync(new URL('./components/SettingsMenu.tsx', import.meta.url), 'utf8');

test('the menu lists the 14 settings once each', () => {
  assert.equal(items.length, 14);
  assert.equal(new Set(items.map((i) => i.id)).size, 14);
  assert.equal(new Set(items.map((i) => i.label)).size, 14);
});

test('every setting shows a value: read from the host, or from the window', () => {
  const host = menu.slice(menu.indexOf('const HOST_VALUES'), menu.indexOf('export function SettingsMenu'));
  const local = menu.slice(menu.indexOf('const values: Values'), menu.indexOf('return (\n    <>'));
  for (const { id } of items) {
    const key = new RegExp(`^\\s+'?${id}'?: `, 'm');
    assert.ok(key.test(host) !== key.test(local), `${id} has exactly one value source`);
  }
});

test('values read as words', () => {
  assert.deepEqual([onOff(true), onOff(false)], ['On', 'Off']);
  assert.deepEqual([countLabel(0, 'word'), countLabel(1, 'word'), countLabel(2, 'word')], ['0 words', '1 word', '2 words']);
  assert.deepEqual((['stored', 'env', 'none'] as const).map(linearKeyLabel), ['Key saved', 'From environment', 'No key']);
});
