import { useState } from 'react';
import type { RenderMessage } from '../../../shared/types';
import { MarkdownView } from './MarkdownView';
import { reasoningLine, reasoningTitle } from './reasoning-util';

/**
 * A thinking block as one line among the tool lines: « Thinking » while it is open, then its duration and the first
 * words of the summary; a click opens the whole text. The summary lands in a burst at the end of the block, so the
 * open state has no text to show. The caller renders nothing for a settled block that carries no summary.
 */
export function ReasoningRow({ message }: { message: RenderMessage }) {
  const [open, setOpen] = useState(false);
  const text = message.reasoning?.trim() ?? '';
  if (message.thinking) {
    return (
      <div className="av-reasoning av-reasoning-live" role="status" aria-live="polite">
        <div className="av-reasoning-head">
          <span className="av-reasoning-glyph" aria-hidden="true">✻</span>
          <span className="av-reasoning-title">Thinking</span>
        </div>
      </div>
    );
  }
  return (
    <div className="av-reasoning">
      <button type="button" className="av-reasoning-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="av-reasoning-glyph" aria-hidden="true">✻</span>
        <span className="av-reasoning-title">{reasoningTitle(message.reasoningMs)}</span>
        {!open && <span className="av-reasoning-line">{reasoningLine(text)}</span>}
      </button>
      {open && (
        <div className="av-reasoning-body av-md">
          <MarkdownView text={text} done />
        </div>
      )}
    </div>
  );
}
