import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain .mjs script, no types
import { refuseUntouched, untouchedTests } from '../../scripts/touched-tests-guard.mjs';

const changed = ['src/main/worker-release.ts', 'src/cli/new.test.ts', 'docs/a.md'];
const agent = { ORCHESTRA_WS_ID: 'x' };
const run = (files: string[], env: Record<string, string> = agent, list: string[] | null = changed): string | null =>
  refuseUntouched(files, { env, root: '/r', cwd: '/r', changed: () => list });

test('an edited test and the tests of an edited source beside it are yours; a neighbour, another directory or a longer name is not', () => {
  assert.deepEqual(untouchedTests(['src/cli/new.test.ts', 'src/main/worker-release.test.ts', 'src/main/conge-host.test.ts'], changed), []);
  const not = ['src/shared/worker-release.test.ts', 'src/main/congestion.test.ts', 'src/main/bus.test.ts'];
  assert.deepEqual(untouchedTests(not, changed), not);
});

test('an agent session refuses the untouched files and names the command that is left', () => {
  const r = run(['--test-name-pattern=x', 'src/main/worker-release.test.ts', 'src/main/bus.test.ts']);
  assert.match(r ?? '', /1 of 2 test file/);
  assert.match(r ?? '', /Run: node scripts\/hermetic-test\.mjs src\/main\/worker-release\.test\.ts\n/);
  assert.match(run(['src/**/*.test.ts']) ?? '', /let the CI answer/);
});

test('it lets through: yours only, a file outside the repo, a person, the CI, the two overrides, an unreadable git', () => {
  assert.equal(run(['src/main/worker-release.test.ts']), null);
  assert.equal(run(['/elsewhere/a.test.mjs']), null);
  const envs: Record<string, string>[] = [{}, { ...agent, CI: '1' }, { ...agent, ALL_TESTS: '1' }, { ...agent, FULL_SUITE: '1' }];
  for (const env of envs) assert.equal(run(['src/main/bus.test.ts'], env), null);
  assert.equal(run(['src/main/bus.test.ts'], agent, null), null);
});
