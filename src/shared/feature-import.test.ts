import test from 'node:test';
import assert from 'node:assert/strict';
import { invocationsOf } from './shell-commands.ts';
import { todaysArgv } from './feature-import.ts';
import { VERB_ROUTES } from './cli-verb-routes.ts';

const ran = (source: string): string[] => invocationsOf('orchestra', source).map((a) => a.join(' '));

test('the program of every simple command is found: chains, substitutions, keywords, wrappers', () => {
  assert.deepEqual(ran('a && orchestra a1 | orchestra a2; (orchestra a3) & { orchestra a4; }'), ['a1', 'a2', 'a3', 'a4']);
  assert.deepEqual(ran('if orchestra b1; then env X=1 orchestra b2; else nohup timeout -k 1 5 orchestra b3 >out 2>&1; fi'), ['b1', 'b2', 'b3']);
  // a substitution is listed before the command that holds it
  assert.deepEqual(ran('x=`orchestra c1`; y=$(cd /t && orchestra c2); echo "n=$(orchestra c3)" $((1+2))').sort(), ['c1', 'c2', 'c3']);
  assert.deepEqual(ran('case $x in a) orchestra d1;; *) orchestra d2 ;; esac\norchestra d3 \\\n  --flag'), ['d1', 'd2', 'd3 --flag']);
  assert.deepEqual(ran('echo ids | xargs -n 1 orchestra e1; "/opt/x/orchestra" e2; diff <(orchestra e3) f'), ['e1', 'e2', 'e3']);
});

test('quoted text, heredoc bodies, comments and lookups run nothing', () => {
  for (const source of [
    'echo "orchestra bus check; orchestra spawn"',
    "echo 'x\norchestra spawn'",
    'cat <<EOF\norchestra bus check\nEOF',
    "python3 - <<'PY'\nrun('$(orchestra spawn)')\nPY",
    'true # ; orchestra spawn',
    'command -v orchestra; which orchestra; cat orchestra; node orchestra.js',
  ]) assert.deepEqual(ran(source), [], source);
  // an unquoted delimiter runs what is substituted in the body, and the script goes on after it
  assert.deepEqual(ran('cat <<EOF\nnow $(orchestra f1)\nEOF\norchestra f2'), ['f1', 'f2']);
});

test('a backtick closes its own substitution, a shift is no heredoc, `EOF)` ends a body', () => {
  assert.deepEqual(ran('msg="run `orchestra bus check`; orchestra spawn"'), ['bus check']);
  assert.deepEqual(ran('gh pr create --body "uses `date`; then\norchestra spawn"'), []);
  assert.deepEqual(ran('echo "v=`orchestra g1`" && orchestra g2').sort(), ['g1', 'g2']);
  assert.deepEqual(ran('a=`orchestra h1`; b=`orchestra h2`'), ['h1', 'h2']);
  assert.deepEqual(ran('(( n = 1 << 4 ))\nfor (( i=0; i<<1; i++ )); do orchestra i1; done\norchestra i2'), ['i1', 'i2']);
  assert.deepEqual(ran('x=$(cat <<EOF\nhi\nEOF)\norchestra j1'), ['j1']);
});

test('every old top-level name becomes a grammar spelling', () => {
  assert.deepEqual(todaysArgv(['check', '--run', 'r']), ['bus', 'check', '--run', 'r']);
  assert.deepEqual(todaysArgv(['spawn', '--task', 't']), ['workspace', 'spawn', '--task', 't']);
  assert.deepEqual(todaysArgv(['linear', 'add', 'X-1']), ['ticket', 'add', 'X-1']);
  assert.deepEqual(todaysArgv(['accounts']), ['account', 'list']);
  assert.deepEqual(todaysArgv(['add-repo', '/p']), ['repo', 'add', '/p']);
  assert.deepEqual(todaysArgv(['bus', 'check']), ['bus', 'check']);
  for (const [old, route] of Object.entries(VERB_ROUTES)) assert.equal(todaysArgv([old, 'list'])[0], route.noun, old);
});
