// Pure text helpers of the reasoning row, React-free so `node --test` can exercise them.

/** The folded line: the summary with its markdown marks and line breaks flattened. */
export function reasoningLine(text: string): string {
  return text.replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();
}

/** « Thought 5s », « Thought 2m 05s », or « Thought » when the duration is unknown. */
export function reasoningTitle(ms: number | undefined): string {
  if (ms === undefined) return 'Thought';
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `Thought ${s}s` : `Thought ${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}
