// Pure text helpers of the reasoning row, React-free so `node --test` can exercise them.
import { reasoningDuration } from '../../../shared/tool-line.ts';

/** The folded line: the summary with its markdown marks and line breaks flattened. */
export function reasoningLine(text: string): string {
  return text.replace(/[`*]/g, '').replace(/\s+/g, ' ').trim();
}

/** « Thought 5s », « Thought 2m 05s », or « Thought » when the duration is unknown. */
export function reasoningTitle(ms: number | undefined): string {
  return `Thought ${reasoningDuration(ms)}`.trim();
}
