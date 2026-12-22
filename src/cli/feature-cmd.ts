// PLACEHOLDER for #1045's `orchestra feature report` (frozen interface v1). CONNECT replaces this file with #1045's; the two #1048 calls below move into it.
import { FEATURE_CATALOGUE } from '../shared/feature-catalogue.ts';
import { buildFeatureReport } from '../shared/feature-report.ts';
import { attachMechanismFigures, mechanismLines } from '../main/feature-mechanisms.ts';

export function runFeatureCommand(argv: string[], deps: { home: string; now: () => number }): { exit: number; stdout: string; stderr: string } {
  const report = attachMechanismFigures(buildFeatureReport([], FEATURE_CATALOGUE, deps.now()), deps.home, deps.now());
  const stdout = argv.includes('--json') ? `${JSON.stringify(report)}\n` : report.features.map((f) => [f.name, ...mechanismLines(f)].join('\n')).join('\n') + '\n';
  return { exit: 0, stdout, stderr: '' };
}
