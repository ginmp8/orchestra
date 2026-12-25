// #1154 — the node:test reporter of `pnpm run check:repo`: one line per red or skipped test, with its file. Suites that only failed through a child are left out.
import path from 'node:path';

const firstLine = (e) => String(e?.cause?.message ?? e?.cause ?? e?.message ?? '').split('\n').find((l) => l.trim()) ?? '';
const where = (d) => (d.file ? path.relative(process.cwd(), d.file) : d.name);

export default async function* repoChecksReporter(source) {
  let pass = 0;
  for await (const { type, data } of source) {
    if (type === 'test:fail') {
      if (data.details?.error?.failureType === 'subtestsFailed' || data.todo !== undefined) continue;
      yield `RED\t${where(data)}\t${data.name}\t${firstLine(data.details?.error)}\n`;
    } else if (type === 'test:pass') {
      if (data.skip !== undefined) yield `SKIP\t${where(data)}\t${data.name}\n`;
      else if (data.details?.type !== 'suite') pass++;
    }
  }
  yield `PASS\t${pass}\n`;
}
