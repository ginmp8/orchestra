// #1201: a rig's home holds the daemon's socket (sun_path, 107 bytes). No worktree name in it; still too deep = refused at the rig's start.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultAttachSocketPath } from './hostd-client.ts';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HELPER = path.join(repo, 'scripts', 'lib', 'rig-home.mjs');
const call = (rigDir: string, arm?: string) => spawnSync(process.execPath, ['--input-type=module', '-e',
  `import { rigArmDir } from ${JSON.stringify(HELPER)}; console.log(rigArmDir(${JSON.stringify(rigDir)}${arm ? `, ${JSON.stringify(arm)}` : ''}))`], { encoding: 'utf8' });
/** A rig dir under which the plain arm's socket is exactly `bytes` long. */
const rigDirFor = (bytes: number) => `/r/${'x'.repeat(bytes - '/r//arm/oh/hostd-attach.sock'.length)}`;

test('an arm dir whose daemon socket is 107 bytes is given, its socket staying in the home', () => {
  const r = call(rigDirFor(107));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const home = path.join(r.stdout.trim(), 'oh');
  assert.equal(defaultAttachSocketPath(home), path.join(home, 'hostd-attach.sock'));
  assert.equal(call('/r/d', 'help-noworkspace').stdout.trim(), '/r/d/arm-help-noworkspace');
});

test('one byte more is refused in one line that says so', () => {
  const r = call(rigDirFor(108));
  assert.equal(r.status, 3);
  assert.equal(r.stderr, '');
  assert.match(r.stdout, /^REFUSED: .*socket path.*108 bytes.*limit 107.*E2E_RIG_BASE[^\n]*\n$/);
});

test('no rig names a directory of its rig dir after the worktree (--label / the app dir)', () => {
  const offenders: string[] = [];
  for (const f of fs.readdirSync(path.join(repo, 'scripts'), { recursive: true, encoding: 'utf8' })) {
    if (!/\.(mjs|sh)$/.test(f)) continue;
    fs.readFileSync(path.join(repo, 'scripts', f), 'utf8').split('\n').forEach((line, i) => {
      if (/(RIG_DIR|rigArmDir\()[^;]*\bLABEL\b/.test(line)) offenders.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, []);
});
