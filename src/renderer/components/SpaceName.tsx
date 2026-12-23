// A sidebar row's name (GLOSSARY.md "Nom d'espace"): rôle in its family's colour, name, ticket — and the header above the agents of one ticket.
import type { Workspace } from '../../shared/types';
import { nameUnderHeader, roleLook, spaceLabel, ticketText, type TicketGroup } from '../../shared/space-name';

export function SpaceName({ w, group }: { w: Workspace; /** the ticket header above this row, when there is one */ group?: TicketGroup }) {
  const role = roleLook(w);
  const own = spaceLabel(w);
  return (
    <span className="sn">
      {role && <em className={`sn-role sn-${role.family}`}>{role.word}</em>}
      <span className="sn-text">{group ? nameUnderHeader(own, group.name) : own}</span>
      {w.ticket && !group && <span className="sn-ticket">{ticketText(w.ticket)}</span>}
    </span>
  );
}

/** The line above a ticket's agents. A merged ticket is this line alone; a click shows its agents again. */
export function TicketHeader({ group, depth, merged, open, onToggle, inTree }: {
  group: TicketGroup; depth: number; merged: boolean; open: boolean; onToggle: () => void; inTree: boolean;
}) {
  const body = (
    <>
      <span className="sn-text">{group.name}</span>
      {merged && <span className="sn-merged">✓ fusionné</span>}
      <span className="sn-ticket">{ticketText(group.ticket)}</span>
    </>
  );
  const cls = `ticket-head${merged ? ' merged' : ''}${inTree ? ' ws-in-selected-tree' : ''}`;
  const style = { '--ws-depth': depth } as React.CSSProperties;
  return merged ? (
    <button className={cls} style={style} aria-expanded={open} title={`${group.name} — ${open ? 'hide' : 'show'} its ${group.ids.length} agent${group.ids.length === 1 ? '' : 's'}`} onClick={onToggle}>{body}</button>
  ) : (
    <div className={cls} style={style} title={group.name}>{body}</div>
  );
}
