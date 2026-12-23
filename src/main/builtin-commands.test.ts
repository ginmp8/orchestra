import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rememberBuiltinCommands, rememberedBuiltinCommands } from './builtin-commands.ts';

test('built-ins are remembered per account on disk, without the repo\'s own skills and commands', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builtin-cmds-'));
  const before = process.env.ORCHESTRA_HOME;
  try {
    const home = (n: string): string => { const d = path.join(root, n); fs.mkdirSync(d); process.env.ORCHESTRA_HOME = d; return d; };
    const project = path.join(root, 'repo');
    const account = path.join(root, 'acct');
    fs.mkdirSync(path.join(project, '.claude', 'commands'), { recursive: true });
    fs.writeFileSync(path.join(project, '.claude', 'commands', 'deploy.md'), 'x');
    const names = (dir: string): string[] => rememberedBuiltinCommands(dir).map((s) => `${s.name}:${s.source}`);

    const h1 = home('h1');
    assert.deepEqual(names(account), [], 'nothing learnt yet');
    rememberBuiltinCommands(account, project, ['ship', 'deploy', 'insights', 'usage', 'slack:standup', 'mcp__notion__x', '__hidden'], [{ name: 'ship', description: '', source: 'project' }]);
    assert.deepEqual(names(account), ['insights:builtin', 'usage:builtin']);
    assert.deepEqual(names('/never-ran'), ['insights:builtin', 'usage:builtin'], 'another account borrows the list');
    rememberBuiltinCommands(account, project, [], []);
    assert.deepEqual(names(account), ['insights:builtin', 'usage:builtin'], 'an empty report never erases the list');

    home('h2');
    assert.deepEqual(names(account), []);
    process.env.ORCHESTRA_HOME = h1; // cache dropped by the switch: read back from disk
    assert.deepEqual(names(account), ['insights:builtin', 'usage:builtin'], 'survives a restart');
    fs.writeFileSync(path.join(home('h3'), 'builtin-commands.json'), '{broken');
    assert.deepEqual(names(account), [], 'a corrupt file is an empty list, not a crash');
  } finally {
    if (before === undefined) delete process.env.ORCHESTRA_HOME; else process.env.ORCHESTRA_HOME = before;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
