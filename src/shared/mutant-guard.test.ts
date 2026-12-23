import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
// @ts-expect-error plain .mjs script, no types
import { refusesMutantRun } from '../../scripts/mutant-guard.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));

const REFUSED = [
  'node scripts/conge-mutants.mjs',
  'node scripts/conge-mutants.mjs > "$TMPDIR/mut.log" 2>&1; echo exit=$?',
  'cd /x/y && node --experimental-strip-types --no-warnings scripts/conge-auto-mutants.mjs 2>&1 | grep SURVIVED',
  'timeout 290 node scripts/slack-bot-mutants.mjs --only M24-nonfillie-caller-posts',
  '{ start=$(date +%s); node scripts/conge-mutants.mjs; }',
  'RG_MUTANT_PART=1/4 node --test --experimental-strip-types src/shared/role-guard-vf2.matrix.ts',
  'pnpm run test:conge-mutants',
  'pnpm -s test:fanout-audit-mutants-7',
  'python3 scripts/acces-mobile-mutants.py',
  'nohup ./scripts/e2e-browser-cli-mutants.sh &',
  "cat > a <<'EOF'\ntext\nEOF\nnode scripts/conge-mutants.mjs",
  'node scripts/a-mutants.mjs --check-anchors && node scripts/a-mutants.mjs',
];
const ALLOWED = [
  'node scripts/conge-mutants.mjs --check-anchors',
  'node --experimental-strip-types scripts/ci/mutant-anchors.mjs',
  'MUTANTS=1 node scripts/conge-mutants.mjs --only M01',
  'sed -n 1,80p scripts/fanout-run-end-mutants.mjs; ls scripts/*mutants*.mjs | head',
  'git add scripts/conge-mutants.mjs && git commit -m "test: node scripts/conge-mutants.mjs is green"',
  "gh pr create --body \"$(cat <<'EOF'\nRun:\nnode scripts/conge-mutants.mjs\nEOF\n)\"",
  "python3 - <<'EOF'\np='scripts/conge-mutants.mjs'\nEOF",
  'node scripts/hermetic-test.mjs src/shared/mutant-guard.test.ts',
  'node scripts/ci/rigs.mjs paths --write test:slack-context-mutants',
  'grep -n "mutants" package.json',
];
for (const c of REFUSED) test(`refused: ${JSON.stringify(c)}`, () => assert.equal(refusesMutantRun(c), true));
for (const c of ALLOWED) test(`allowed: ${JSON.stringify(c)}`, () => assert.equal(refusesMutantRun(c), false));

test('the hook .claude/settings.json installs exits 2 with the reason on a run, 0 on anything else', () => {
  const hook = JSON.parse(readFileSync(`${root}.claude/settings.json`, 'utf8')).hooks.PreToolUse[0];
  assert.equal(hook.matcher, 'Bash');
  const call = (command: string) => spawnSync('sh', ['-c', hook.hooks[0].command], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8', env: { PATH: process.env.PATH, CLAUDE_PROJECT_DIR: root } });
  const refused = call('node scripts/conge-mutants.mjs');
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /GitHub runs them nightly/);
  assert.equal(call('node scripts/conge-mutants.mjs --check-anchors').status, 0);
  assert.equal(call('ls').status, 0);
});
