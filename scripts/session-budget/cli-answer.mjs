// CLI-answer rig (#897): agent B answers (by running the BUILT `orchestra agent permission|answer` against the real /call route) agent A's REAL parked permission request / AskUserQuestion (real session path + real `claude` CLI +
// real keeper against the fake API, zero tokens) through the production answer path; A answering its own is refused. Clauses:
//   permission  B allows → A's tool ran; B denies → the tool did not run and A's model received the denial; a second answer is refused
//   question    B answers an AskUserQuestion → A's turn continued with B's answer (the tool_result carries it); allow / deny on a question is refused
//   self        A allows / denies / answers its OWN request → refused, the reason names self-approval, journal line `refused`, the request stays parked
//   journal     one line per write call, `ok` for B's answers, `refused` for A's own
// `--proof` adds the must-FAIL mutant arm (self-approval check removed → `self` RED).
//   node scripts/session-budget/cli-answer.mjs [--proof] [--verbose]
import path from 'node:path';
import { runCliAnswerArm, ensureBuilt } from './harness.mjs';

const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
const proof = process.argv.includes('--proof');
const has = (t, ...xs) => xs.every((x) => String(t ?? '').includes(x));
const okExit = (o) => o?.code === 0;
const refusedSelf = (o) => typeof o?.code === 'number' && o.code !== 0 && /self-approval/.test(o.stderr ?? ''); // non-zero exit, the reason on stderr

export function judgeCliAnswer(r) {
  const j = r.journal ?? [];
  const selfLines = j.filter((l) => l.caller === 'ws-answer-a' && l.target === 'ws-answer-a');
  return {
    permission: r.waitedBeforeAnswer === true && okExit(r.allow) && r.ran1 === true && (r.allowAgain?.code ?? 0) !== 0
      && okExit(r.deny) && r.ran2 === false && has(r.denyResult, 'Denied by workspace ws-answer-b'),
    question: (r.askWrongVerb?.code ?? 0) !== 0 && r.askStillParked === true && okExit(r.answer) && has(r.askResult, 'dev-1'),
    self: refusedSelf(r.selfPerm) && refusedSelf(r.selfPermDeny) && refusedSelf(r.selfAsk)
      && r.selfPermStillParked === true && r.selfAskStillParked === true,
    journal: selfLines.length === 3 && selfLines.every((l) => l.outcome === 'refused' && /self-approval/.test(l.reason ?? ''))
      && j.some((l) => l.caller === 'ws-answer-b' && l.method === 'agentSdkPermissionReply' && l.outcome === 'ok')
      && j.some((l) => l.caller === 'ws-answer-b' && l.method === 'agentSdkAnswerableReply' && l.outcome === 'ok'),
  };
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
  ensureBuilt(repo);
  let bad = 0;
  const arm = async (label, mutant, wantFail) => {
    const res = await runCliAnswerArm({ repo, arm: 'answer', mutant, timeoutMs: 150_000 });
    const r = res.cliAnswer;
    if (res.void || res.error || !r || r.error) {
      bad++;
      console.log(`${label}: BROKEN ${res.error ?? r?.error ?? 'no result'}${res.root ? ` (root ${res.root})` : ''}`);
      if (r) console.log(`  ${JSON.stringify(r)}`);
      return;
    }
    const failed = Object.entries(judgeCliAnswer(r)).filter(([, ok]) => !ok).map(([k]) => k);
    const ok = JSON.stringify(failed) === JSON.stringify(wantFail);
    if (!ok) bad++;
    console.log(`${label}: ${failed.length ? `FAIL [${failed.join(', ')}]` : 'PASS'} (${ok ? 'expected' : `UNEXPECTED — wanted ${wantFail.length ? `FAIL [${wantFail.join(', ')}]` : 'PASS'}`})`);
    if (!ok || process.argv.includes('--verbose')) console.log(`  ${JSON.stringify(r)}`);
  };
  await arm('cli-answer', null, []);
  if (proof) await arm('mutant-no-self-approval', 'ca-no-self-approval', ['self', 'journal']);
  console.log(bad ? `cli-answer: DIRTY (${bad})` : 'cli-answer: CLEAN');
  process.exit(bad ? 1 : 0);
}
