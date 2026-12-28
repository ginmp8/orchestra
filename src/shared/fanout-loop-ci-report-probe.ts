// #929 — at run start (switch `criteriaTests`) the loop reads the target branch's latest CI runs ONCE: no JUnit artifact on any of them = the CI publishes nothing the loop can read, so no criterion can be proven by CI —
// one journal event + one warning line say so, and the run still starts (the reviewers then prove the criteria by local runs). The same line heads the closing report when a criterion read `no-report` (fanout-report.ts).
import { runReposOf } from './fanout-repos.ts';
import type { LoopCtx } from './fanout-loop.ts';
import { withLoop } from './fanout-loop-side.ts';
import { criteriaTestsOn } from './fanout-state.ts';
import { NO_REPORT_LINE } from './junit.ts';

export async function stepCiReportProbe(ctx: LoopCtx): Promise<void> {
  const { deps } = ctx;
  if (!criteriaTestsOn(ctx.st()) || ctx.st().loop.ciProbe) return;
  let reports: number | null = null;
  let probed = false;
  for (const { repo, target } of runReposOf(ctx.st())) { // several repositories: each one's target is read (the run records the lowest count: one with none = the report says so)
    const forge = repo && deps.repoPorts && ctx.st().repos ? deps.repoPorts(repo).forge : deps.forge;
    if (!forge.targetCiReport) continue;
    probed = true;
    const where = ctx.st().repos ? `${repo} ${target}` : deps.options.target;
    const branch = ctx.st().repos ? target : deps.options.target;
    let n: number | null = null;
    try { n = (await forge.targetCiReport(branch))?.reports ?? null; } catch (e) { ctx.note(`CI report probe: the latest CI runs of ${where} cannot be read (${(e instanceof Error ? e.message : String(e)).slice(0, 120)}) — the run starts, criteria are read per head`, { kind: 'criteria-ci', reason: 'probe-unreadable', branch: where }); }
    if (n !== null) reports = reports === null ? n : Math.min(reports, n);
    if (n === 0) ctx.note(`WARNING: ${NO_REPORT_LINE} (no JUnit artifact on the latest CI runs of ${where})`, { kind: 'criteria-ci', reason: 'no-report-at-start', branch: where });
  }
  if (probed) ctx.update((x) => withLoop(x, { ...x.loop, ciProbe: { at: deps.now(), reports } })); // once per run, whatever it read (a relaunch does not say it again)
}
