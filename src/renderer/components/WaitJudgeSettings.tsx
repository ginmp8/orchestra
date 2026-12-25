import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { WaitJudgeModelSelect } from './WaitJudgeModelSelect';

/** The « T'attend » judging switch (#1135): OFF by default. A workspace is excluded from it on its own row, before or after turning it on. */
export function WaitJudgeSettings({ onClose }: { onClose: () => void }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void window.orchestra.waitJudgeEnabled().then(setEnabled).catch(() => {});
  }, []);
  const toggle = async () => {
    if (busy || enabled === null) return;
    setBusy(true);
    try {
      setEnabled(await window.orchestra.setWaitJudgeEnabled(!enabled));
    } catch {
      // Not saved: the switch keeps showing what the host holds.
    } finally {
      setBusy(false);
    }
  };
  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal sound-settings wait-judge-settings">
        <h2>T’attend</h2>
        <div className="sound-hint">
          When the turn of an agent with no parent ends, a small model (chosen below) reads your last message and the agent’s, on that agent’s own Claude account,
          and lists the workspace under « T’attend » if the agent cannot go on without you. To keep a private workspace from being read, exclude it from its
          row (hover, then the eye button) — before turning this on.
        </div>
        <div className="sound-list">
          <button
            className={`sound-row ${enabled ? 'selected' : ''}`}
            role="switch"
            aria-checked={!!enabled}
            data-wait-judge-switch
            disabled={busy || enabled === null}
            onClick={() => void toggle()}
          >
            <span className="sound-radio" aria-hidden="true">
              <span className="sound-radio-dot" />
            </span>
            <span className="sound-meta">
              <span className="sound-name">Judge turn ends — {enabled ? 'ON' : 'OFF'}</span>
              <span className="sound-desc">Off by default. Agents started by another agent are never judged.</span>
            </span>
          </button>
        </div>
        <WaitJudgeModelSelect />
        <div className="modal-actions">
          <button className="btn" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
