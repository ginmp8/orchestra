import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentQueuedPrompt } from '../../../shared/types';
import { digestQueuedPrompt, type QueuedPromptDigest, type QueuedPromptKind } from '../../../shared/queued-prompt-digest';

/** The queue tray — prompts parked behind the in-flight turn, sitting between
 *  the transcript and the composer.
 *
 *  Why a dedicated strip rather than ghost bubbles in the transcript: the
 *  transcript SCROLLS, so a queued prompt can sit off-screen exactly when the
 *  user wants to cancel it (measured on the UI prototype — the third of three
 *  queued messages was already out of view). Docked above the composer, the
 *  queue is always visible and always the same distance from the send button.
 *
 *  Delivery order is the list order, top-first. The header states the resulting
 *  turn count in words because "3 queued" alone doesn't say whether that's three
 *  turns or one — which is the whole point of merging.
 *
 *  One line per prompt: a Slack request or a wake order carries paragraphs written
 *  for the agent, which filled the pane. The row shows the digest; a click opens it. */
export interface QueueTrayProps {
  queued: AgentQueuedPrompt[];
  onRemove: (id: string) => void;
  onEdit: (id: string, text: string) => void;
  onMove: (id: string, dir: -1 | 1) => void;
  onCoalesce: (id: string, on: boolean) => void;
  onMergeAll: () => void;
}

/** How many turns this queue will produce — a run of merged entries collapses
 *  into one. Mirrors `promptStream`'s coalesce loop; kept in sync by the tests
 *  in agent-components.test.ts. */
export function turnCount(queued: AgentQueuedPrompt[]): number {
  if (queued.length === 0) return 0;
  // Every entry starts a turn unless the entry BEFORE it merged into it.
  return queued.reduce((n, q, i) => (i > 0 && queued[i - 1].coalesceWithNext ? n : n + 1), 0);
}

export function QueueTray({
  queued,
  onRemove,
  onEdit,
  onMove,
  onCoalesce,
  onMergeAll,
}: QueueTrayProps) {
  if (queued.length === 0) return null;
  const turns = turnCount(queued);
  const allMerged = turns === 1 && queued.length > 1;
  return (
    <div className="av-queue" role="region" aria-label="Queued messages">
      <div className="av-queue-head">
        <span className="av-queue-count">
          {queued.length} queued
        </span>
        <span className="av-queue-sub">
          → will run as {turns} turn{turns > 1 ? 's' : ''} after this one
        </span>
        <span className="av-queue-spacer" />
        {queued.length > 1 && !allMerged && (
          <button className="av-queue-btn" onClick={onMergeAll}>
            Merge all into one turn
          </button>
        )}
      </div>
      <div className="av-queue-list">
        {queued.map((q, i) => (
          <QueueRow
            key={q.id}
            entry={q}
            index={i}
            total={queued.length}
            onRemove={onRemove}
            onEdit={onEdit}
            onMove={onMove}
            onCoalesce={onCoalesce}
          />
        ))}
      </div>
    </div>
  );
}

const ICONS: Record<QueuedPromptKind, string> = {
  slack: 'M6 2v12M10 2v12M2 6h12M2 10h12',
  fleet: 'M8 2.5a3.5 3.5 0 0 1 3.5 3.5v3l1.2 2H3.3l1.2-2V6A3.5 3.5 0 0 1 8 2.5ZM6.8 13.5h2.4',
  agent: 'M3 3h10v7.5H7L4 13v-2.5H3Z',
  host: 'M8.8 2 4 9h3.4l-.6 5L12 7H8.4Z',
  you: 'M8 8a2.7 2.7 0 1 0 0-5.4A2.7 2.7 0 0 0 8 8ZM3 13.5c.6-2.4 2.5-3.5 5-3.5s4.4 1.1 5 3.5',
};

/** An opened row that is not the user's own text: the content, then the exact prompt on demand. */
function QueueDetail({ digest, raw }: { digest: QueuedPromptDigest; raw: string }) {
  const [full, setFull] = useState(false);
  return (
    <div className="av-queue-detail">
      {full ? (
        <pre className="av-queue-raw">{raw}</pre>
      ) : (
        <>
          {digest.thread.map((m, i) => (
            <div className="av-queue-msg" key={i}>
              <span className="av-queue-msg-who">
                {m.who} {m.time}
              </span>
              <span>{m.text}</span>
            </div>
          ))}
          <div className="av-queue-ask">{digest.title}</div>
        </>
      )}
      {raw !== digest.title && (
        <button className="av-queue-btn av-queue-full" onClick={() => setFull((f) => !f)}>
          {full ? 'Show summary' : 'Show full prompt'}
        </button>
      )}
    </div>
  );
}

function QueueRow({
  entry,
  index,
  total,
  onRemove,
  onEdit,
  onMove,
  onCoalesce,
}: {
  entry: AgentQueuedPrompt;
  index: number;
  total: number;
  onRemove: (id: string) => void;
  onEdit: (id: string, text: string) => void;
  onMove: (id: string, dir: -1 | 1) => void;
  onCoalesce: (id: string, on: boolean) => void;
}) {
  const digest = useMemo(() => digestQueuedPrompt(entry.text, entry.typedByUser), [entry.text, entry.typedByUser]);
  // Your own text opens straight in the editor; anything else opens read-only (Edit still edits the whole prompt).
  const own = digest.kind === 'you';
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(entry.text);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editing) {
      ref.current?.focus();
      ref.current?.select();
    }
  }, [editing]);

  // An edit landing from ANOTHER window (or a coalesce rewriting the text) must
  // not be clobbered by this row's stale draft — resync whenever the
  // authoritative text changes while we're not actively editing it.
  useEffect(() => {
    if (!editing) setDraft(entry.text);
  }, [entry.text, editing]);

  const commit = () => {
    const t = draft.trim();
    // An empty edit is a cancel-by-clearing; treat it as a no-op instead of
    // sending an empty turn the agent can do nothing with.
    if (t && t !== entry.text) onEdit(entry.id, t);
    else setDraft(entry.text);
    setEditing(false);
  };

  const isLast = index === total - 1;

  return (
    <div
      className={`av-queue-row${entry.coalesceWithNext ? ' av-queue-row-merged' : ''}`}
      data-queue-index={index}
    >
      {editing ? (
        <textarea
          ref={ref}
          className="av-queue-edit"
          value={draft}
          rows={Math.min(6, Math.max(1, draft.split('\n').length))}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            // Enter commits, Shift+Enter keeps a newline — same contract as the
            // composer, so the muscle memory carries over.
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setDraft(entry.text);
              setEditing(false);
            }
            // Don't let Escape/Enter reach the composer's global handlers (Esc
            // there INTERRUPTS the turn — a brutal outcome for cancelling an edit).
            e.stopPropagation();
          }}
          aria-label={`Edit queued message ${index + 1}`}
        />
      ) : (
        <button
          type="button"
          className="av-queue-main"
          aria-expanded={own ? undefined : open}
          onClick={() => (own ? setEditing(true) : setOpen((o) => !o))}
          title={own ? 'Click to edit' : open ? 'Close' : 'Click to read'}
        >
          <svg
            className={`av-queue-glyph av-queue-glyph-${digest.kind}`}
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
          >
            <path d={ICONS[digest.kind]} />
          </svg>
          <span className="av-queue-source">{digest.source}</span>
          <span className="av-queue-text">{digest.title}</span>
          {digest.meta && <span className="av-queue-meta">{digest.meta}</span>}
        </button>
      )}
      <div className="av-queue-actions">
        <button
          className="av-queue-btn av-queue-icon"
          disabled={isLast}
          aria-pressed={entry.coalesceWithNext}
          onClick={() => onCoalesce(entry.id, !entry.coalesceWithNext)}
          title={
            isLast
              ? 'Nothing after this to merge with'
              : entry.coalesceWithNext
                ? 'Merged with the next message — click to split'
                : 'Merge with the next message into one turn'
          }
          aria-label={entry.coalesceWithNext ? 'Split from next message' : 'Merge with next message'}
        >
          ⧉
        </button>
        <button
          className="av-queue-btn av-queue-icon"
          disabled={index === 0}
          onClick={() => onMove(entry.id, -1)}
          title="Move earlier"
          aria-label={`Move message ${index + 1} earlier`}
        >
          ↑
        </button>
        <button
          className="av-queue-btn av-queue-icon"
          disabled={isLast}
          onClick={() => onMove(entry.id, 1)}
          title="Move later"
          aria-label={`Move message ${index + 1} later`}
        >
          ↓
        </button>
        <button
          className="av-queue-btn"
          onClick={() => setEditing(true)}
          aria-label={`Edit message ${index + 1}`}
        >
          Edit
        </button>
        <button
          className="av-queue-btn av-queue-icon av-queue-remove"
          onClick={() => onRemove(entry.id)}
          title="Cancel this message"
          aria-label={`Cancel message ${index + 1}`}
        >
          ✕
        </button>
      </div>
      {open && !editing && <QueueDetail digest={digest} raw={entry.text} />}
    </div>
  );
}
