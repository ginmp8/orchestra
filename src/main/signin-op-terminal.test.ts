// #1163 — the terminal `op` runs in, on a real PTY: one terminal for every call, its errors apart, a call that never answers ends it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OpTerminal } from './signin-op-terminal.ts';

test('#1163 every command runs in the same terminal; a hung one ends it and the next gets a fresh one', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'signin-term-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "fake 'op'"); // a quote and a space in the path survive the shell
  fs.writeFileSync(bin, `#!/bin/sh
case "$1" in
  tty) tty ;;
  echo) printf '%s\\n' "$2" ;;
  fail) echo '[ERROR] nope' >&2; exit 3 ;;
  hang) sleep 30 ;;
esac
`, { mode: 0o755 });
  const term = new OpTerminal(() => ({ PATH: process.env.PATH }));
  t.after(() => term.dispose());
  const a = await term.run(bin, ['tty'], 5000);
  const b = await term.run(bin, ['tty'], 5000);
  assert.match(a!.stdout.trim(), /^\/dev\/pts\/\d+$/);
  assert.equal(b!.stdout, a!.stdout);
  const odd = `$HOME '"; touch ${dir}/pwned #`;
  const e = await term.run(bin, ['echo', odd], 5000);
  assert.deepEqual([e!.code, e!.stdout, e!.stderr], [0, `${odd}\n`, '']);
  assert.equal(fs.existsSync(path.join(dir, 'pwned')), false);
  const f = await term.run(bin, ['fail'], 5000);
  assert.deepEqual([f!.code, f!.stdout, f!.stderr], [3, '', '[ERROR] nope\n']);
  assert.equal(await term.run(bin, ['hang'], 500), null);
  const after = await term.run(bin, ['tty'], 5000);
  assert.equal(after!.code, 0);
  assert.match(after!.stdout.trim(), /^\/dev\/pts\/\d+$/);
});

test('#1163 the private directory removed under a running app is made again', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'signin-tmp-'));
  const was = process.env.TMPDIR;
  process.env.TMPDIR = tmp;
  t.after(() => {
    if (was === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = was;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const term = new OpTerminal(() => ({ PATH: process.env.PATH }));
  t.after(() => term.dispose());
  assert.equal((await term.run('/bin/echo', ['one'], 5000))!.stdout, 'one\n');
  const made = fs.readdirSync(tmp).filter((n) => n.startsWith('orch-op-'));
  assert.equal(made.length, 1);
  fs.rmSync(path.join(tmp, made[0]!), { recursive: true, force: true });
  const again = await term.run('/bin/echo', ['two'], 5000);
  assert.deepEqual([again!.code, again!.stdout], [0, 'two\n']);
});
