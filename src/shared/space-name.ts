// Nom d'espace (GLOSSARY.md): the name a human reads, stored apart from the git branch and written once. Pure: no Electron, no node:*.
import { workspaceRole, type FleetRole } from './fleet-roles.ts';
import type { Workspace } from './types.ts';

/** Longest space name: one sidebar line. */
export const SPACE_NAME_MAX = 40;
export const TICKET_ID_SHAPE = /^[A-Za-z0-9._#:-]{1,64}$/;

type Named = Pick<Workspace, 'branch'> & Partial<Pick<Workspace, 'spaceName' | 'spawnRole' | 'noAgent' | 'parentId' | 'ticket'>>;

/** One printable line, spaces collapsed; null = nothing usable. Longer than the limit is refused by {@link checkSpaceName}, never cut there. */
export function cleanSpaceName(raw: string | null | undefined): string | null {
  const s = (raw ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
  return s || null;
}

export type SpaceNameCheck = { ok: true; name: string } | { ok: false; error: string };
export function checkSpaceName(raw: string | null | undefined): SpaceNameCheck {
  const name = cleanSpaceName(raw);
  if (!name) return { ok: false, error: 'the space name is empty — a few words in the human\'s language, e.g. "Export comptable"' };
  if ([...name].length > SPACE_NAME_MAX) return { ok: false, error: `the space name is ${[...name].length} characters long (${SPACE_NAME_MAX} max): "${name}"` };
  return { ok: true, name };
}

/** A ticket title cut to one line at a word boundary: the stand-in when the plan gave no short name. */
export function shortenTitle(title: string): string {
  const t = cleanSpaceName(title) ?? '';
  const chars = [...t];
  if (chars.length <= SPACE_NAME_MAX) return t;
  const cut = chars.slice(0, SPACE_NAME_MAX - 1).join('');
  const sp = cut.lastIndexOf(' ');
  return `${(sp > SPACE_NAME_MAX / 2 ? cut.slice(0, sp) : cut).replace(/[\s,;:—-]+$/, '')}…`;
}

/** What every surface prints for a workspace: its space name, else its branch. */
export function spaceLabel(ws: Pick<Named, 'branch' | 'spaceName'>): string {
  return ws.spaceName || ws.branch;
}

export type RoleFamily = 'organise' | 'code' | 'controle' | 'explore' | 'autre';
export interface RoleLook { word: string; family: RoleFamily }
const LOOKS: Record<FleetRole, RoleLook> = {
  coordinator: { word: 'pilote', family: 'organise' },
  implementer: { word: 'code', family: 'code' },
  reviewer: { word: 'relit', family: 'controle' },
  verifier: { word: 'vérifie', family: 'controle' },
  acceptor: { word: 'teste', family: 'controle' },
  explorer: { word: 'explore', family: 'explore' },
  scribe: { word: 'note', family: 'autre' },
};
const PLANNER = /^explo-plan-/;

/** The rôle as the human reads it; null = a top-level workspace (never spawned, or its parent is gone): there it sets nothing apart. */
export function roleLook(ws: Named): RoleLook | null {
  if (ws.noAgent) return { word: 'boucle', family: 'organise' };
  if (!ws.parentId) return null;
  const role = workspaceRole(ws);
  if (!role) return null;
  return role === 'explorer' && PLANNER.test(ws.branch) ? { word: 'planifie', family: 'organise' } : LOOKS[role];
}

/** The end of a follow-up's id, `<about>-op<n>` (`followUpIdOf`, fanout-open-point.ts: n = the open point it carries). */
const OP = /-op([1-9][0-9]*)$/;

/** The planned ticket a follow-up corrects (through a follow-up of a follow-up); null = `id` is not a follow-up. */
export function followUpRoot(id: string): string | null {
  let root = id;
  while (OP.test(root)) root = root.replace(OP, '');
  return root === id || !root ? null : root;
}

/** The names a human reads on the follow-ups among `ids`: `Correction 2 : <the ticket's name>`, numbered per corrected ticket in the order they were opened. */
export function followUpNames(ids: readonly string[], names: Readonly<Record<string, string>>): Record<string, string> {
  const point = (id: string): number => Number(OP.exec(id)![1]);
  const seen: Record<string, number> = {};
  const out: Record<string, string> = {};
  for (const id of ids.filter((x) => followUpRoot(x)).sort((a, b) => point(a) - point(b))) {
    const root = followUpRoot(id)!;
    seen[root] = (seen[root] ?? 0) + 1;
    out[id] = `Correction ${seen[root]}${names[root] ? ` : ${names[root]}` : ''}`;
  }
  return out;
}

/** `#123` for a GitHub number, the id itself otherwise. A Boucle's follow-up (`123-op3`) reads the ticket it corrects: that is the one a human can open. */
export function ticketText(id: string): string {
  const root = followUpRoot(id) ?? id;
  return /^\d+$/.test(root) ? `#${root}` : root;
}

/** The rows of one ticket under one parent. */
export interface TicketGroup { ticket: string; /** the merged header's name */ name: string; /** what its first row says */ firstName: string; ids: string[] }

/** One parent's children in reading order: the rows with no ticket first (their order kept), then each ticket by its first agent,
 *  and inside a ticket the order its agents were started. A new agent lands at the end of its ticket: no row ever jumps. */
export function orderByTicket<T extends { ticket?: string; createdAt: number }>(kids: readonly T[]): T[] {
  if (!kids.some((k) => k.ticket)) return [...kids];
  const byTicket = new Map<string, T[]>();
  for (const k of [...kids].filter((x) => x.ticket).sort((a, b) => a.createdAt - b.createdAt)) byTicket.set(k.ticket!, [...(byTicket.get(k.ticket!) ?? []), k]);
  return [...kids.filter((k) => !k.ticket), ...[...byTicket.values()].flat()];
}

/** The ticket groups of one parent's children (already ordered). A merged ticket's header reads the first coder's name, else the first agent's. */
export function ticketGroups(kids: readonly (Named & Pick<Workspace, 'id'>)[]): TicketGroup[] {
  const groups = new Map<string, (Named & Pick<Workspace, 'id'>)[]>();
  for (const k of kids) if (k.ticket) groups.set(k.ticket, [...(groups.get(k.ticket) ?? []), k]);
  return [...groups].map(([ticket, rows]) => ({
    ticket,
    name: spaceLabel(rows.find((r) => workspaceRole(r) === 'implementer') ?? rows[0]),
    firstName: spaceLabel(rows[0]),
    ids: rows.map((r) => r.id),
  }));
}

/** How a ticket's row reads: the first carries name + ticket, the next ones only what `above` (its name, or the merged header's) does not say. */
export function ticketRow(group: TicketGroup, id: string, headed: boolean): { above?: string; showTicket: boolean; first: boolean } {
  const first = group.ids[0] === id;
  if (headed) return { above: group.name, showTicket: false, first };
  return first ? { showTicket: true, first } : { above: group.firstName, showTicket: false, first };
}

/** The words after a row's rôle. `above` = its ticket's name, already printed above it: a row nobody named then adds nothing (its branch is not a name). */
export function rowName(ws: Named, above?: string): string {
  if (above === undefined) return spaceLabel(ws);
  return !ws.spaceName && roleLook(ws) ? '' : nameUnderHeader(spaceLabel(ws), above);
}

/** What a row still says under a name printed above it: nothing when it repeats it, the rest when it extends it. */
export function nameUnderHeader(own: string, header: string): string {
  if (own === header) return '';
  const rest = own.startsWith(header) ? own.slice(header.length) : '';
  return /^[\s,:—-]/.test(rest) ? rest.replace(/^[\s,:—-]+/, '') : own;
}
