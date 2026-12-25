import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { spaceLabel } from '../../shared/space-name';
import { WAITING_SHOWN, byWaitAge, formatWaitAge, type HumanWait } from '../../shared/human-waits';
import type { Workspace } from '../../shared/types';

interface Props {
  onOpen: (workspaceId: string) => void;
}

function Row({ wait, ws, now, onOpen }: { wait: HumanWait; ws: Workspace; now: number; onOpen: Props['onOpen'] }) {
  const name = spaceLabel(ws);
  return (
    <div className="waiting-row" data-wait={wait.id} data-wait-ws={wait.workspaceId}>
      <button type="button" className="waiting-open" title={wait.line} onClick={() => onOpen(wait.workspaceId)}>
        <span className="waiting-line">{wait.line}</span>
        <span className="waiting-sub">
          <span className="waiting-name">{name}</span>
          <i>{wait.sure ? formatWaitAge(now - wait.openedAt) : 'pas sûr'}</i>
        </span>
      </button>
      <button
        type="button"
        className="waiting-dismiss"
        title="Rien à faire"
        aria-label={`Rien à faire : ${name}`}
        onClick={() => void window.orchestra.settleHumanWait(wait.id, 'dismissed')}
      >
        ✓
      </button>
    </div>
  );
}

/** « T'attend » (#1135): what waits for the human, oldest first. Reading a row's workspace leaves it; absent when nothing waits. */
export function WaitingSection({ onOpen }: Props) {
  const waits = useStore((s) => s.humanWaits);
  const workspaces = useStore((s) => s.workspaces);
  const [more, setMore] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const rows = [...waits].sort(byWaitAge).flatMap((wait) => {
    const ws = workspaces.find((w) => w.id === wait.workspaceId && !w.archived);
    return ws ? [{ wait, ws }] : [];
  });
  if (rows.length === 0) return null;
  const shown = more ? rows : rows.slice(0, WAITING_SHOWN);
  const hidden = rows.length - WAITING_SHOWN;
  return (
    <section className="repo-section waiting-section" aria-label="T’attend">
      <div className="waiting-head">
        <span>T’attend</span>
        <b>{rows.length}</b>
      </div>
      <div className="waiting-rows">
        {shown.map(({ wait, ws }) => (
          <Row key={wait.id} wait={wait} ws={ws} now={now} onOpen={onOpen} />
        ))}
      </div>
      {hidden > 0 && (
        <button type="button" className="waiting-more" onClick={() => setMore(!more)}>
          {more ? 'Réduire' : `Voir les ${hidden} autres`}
        </button>
      )}
    </section>
  );
}
