// #1156 — the one classing of a member's shell command, as a table. Commands are invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyCommand, type CommandClass } from './fanout-command-class.ts';

const TABLE: Array<[CommandClass, string[]]> = [
  ['tests', [
    'node --test src/a.test.ts', 'node --experimental-strip-types --test "src/**/*.test.ts"', 'node scripts/hermetic-test.mjs src/a.test.ts', 'pnpm test', 'npm t', 'yarn test', 'pnpm run test:unit -- --watch=false',
    'cd /srv/app && pnpm run build:cli && node --test src/cli/a.test.ts', 'ALL_TESTS=1 timeout 600 node --test a.test.ts 2>&1 | tail -20', 'npx jest src', 'pnpm vitest run', 'pnpm exec mocha', 'pytest -q', 'python3 -m pytest tests', 'go test ./...', 'cargo test', 'make test',
    'bash -lc "cd web && npm test"', 'orchestra fanout check 12 --run r-1', 'sleep 5 && pnpm test', '(cd pkg; jest)',
    '/usr/bin/time -v pnpm test', 'time -p pnpm test', '/usr/bin/time -f "%es" env ALL_TESTS=1 node scripts/hermetic-test.mjs a.test.ts', 'pnpm -w test', 'npm run --prefix web test', 'yarn workspace web test', 'cat <<<"hello"\npnpm test',
    'node --experimental-strip-types src/a.test.ts', 'uv run pytest', 'poetry run pytest -x', 'bundle exec rspec', './gradlew test', 'mvn -q verify', 'docker compose run --rm api npm test', 'out="$(pnpm test 2>&1)"; echo "$out"', 'node node_modules/vitest/vitest.mjs run',
  ]],
  ['typecheck', ['npx tsc --noEmit', 'pnpm run typecheck', 'pnpm tsc -p tsconfig.json', 'pnpm run lint', 'eslint src', 'mypy app', 'cargo clippy', 'node scripts/check-names.mjs', 'make lint', 'node node_modules/typescript/bin/tsc --noEmit']],
  ['build', ['pnpm run build', 'pnpm run build:cli', 'npm run build -- --mode prod', 'vite build', 'npx electron-builder --dir', 'cargo build --release', 'docker build -t x .', 'make']],
  ['rig', ['bash scripts/e2e-waits.sh "$PWD"', './scripts/e2e-hidden.sh', 'pnpm run e2e', 'pnpm run test:e2e', 'pnpm run canary:pause', 'npx playwright test', 'node --test src/main/a.real-host.rig.ts', 'xvfb-run -a node scripts/e2e-drive.mjs', 'pnpm run build && bash scripts/e2e-app.sh']],
  ['wait', ['sleep 60', 'sleep 30; gh pr checks 12', 'until gh run view 1 | grep -q completed; do sleep 20; done', 'while pgrep -f server >/dev/null; do sleep 5; done', 'gh pr checks 12 --watch', 'gh run watch 998', 'wait']],
  ['other', [
    'git status', 'grep -rn "node --test" src', 'echo "sleep 5 && pnpm test"', "printf 'tsc' # pnpm test", 'cat <<EOF > note.md\npnpm test\nsleep 9\nEOF', 'pnpm install', 'npm ci', 'ls scripts/e2e-app.sh', 'cat src/a.test.ts', 'tsc --version', 'gh pr view 12', 'tail -f app.log', 'pnpm run dev', '',
    "git commit -F - <<'MSG'\nfix: run pnpm test\nMSG",
  ]],
];

for (const [cls, commands] of TABLE) {
  test(`classed ${cls}`, () => {
    for (const c of commands) assert.equal(classifyCommand(c), cls, JSON.stringify(c));
  });
}

test('a command after a heredoc is still read', () => {
  assert.equal(classifyCommand("cat > a.json <<'EOF'\n{}\nEOF\nnpx tsc --noEmit"), 'typecheck');
});
