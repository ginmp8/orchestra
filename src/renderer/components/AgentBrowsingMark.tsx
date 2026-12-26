// « An agent is browsing » (#1165): the mark on the workspace's sidebar row. The panel never opens by itself; a click opens it on the agent's tab.
import { useStore } from '../store';
import { spaceLabel } from '../../shared/space-name';
import type { Workspace } from '../../shared/types';

export function AgentBrowsingMark({ w }: { w: Workspace }) {
  const on = useStore((s) => s.agentBrowsing?.some((m) => m.wsId === w.id) ?? false);
  const open = useStore((s) => s.openAgentBrowser);
  if (!on) return null;
  return (
    <button
      type="button"
      className="ab-mark"
      data-ab-mark={w.id}
      aria-label={`${spaceLabel(w)}: the agent is browsing — open its browser page`}
      title="The agent is browsing — click to open its page"
      onClick={(e) => {
        e.stopPropagation(); // a click on the mark is not a click on the row
        void open(w.id);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
        <circle cx="8" cy="8" r="5.75" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path fill="none" stroke="currentColor" strokeWidth="1.2" d="M2.4 8h11.2M8 2.25c1.6 1.5 2.5 3.6 2.5 5.75S9.6 12.25 8 13.75C6.4 12.25 5.5 10.15 5.5 8S6.4 3.75 8 2.25Z" />
      </svg>
    </button>
  );
}
