// #904 — a TARGET names a workspace by id, branch name or handle; the HOST resolves it (the CLI never does). Tiers, most specific first:
// exact id → exact branch → exact name → id prefix (≥ 4 chars; the fleet's 8-char handle is one). Two candidates on a tier = refused, never a guess.

export interface WorkspaceRefCandidate { id: string; name?: string; branch?: string }

export const MIN_PREFIX = 4;

export function resolveWorkspaceRef(raw: string, candidates: readonly WorkspaceRefCandidate[]): { ok: true; id: string } | { ok: false; error: string } {
  const ref = raw.trim();
  if (!ref) return { ok: false, error: 'the target is empty' };
  const exact = candidates.find((c) => c.id === ref);
  if (exact) return { ok: true, id: exact.id };
  const tiers: Array<[string, WorkspaceRefCandidate[]]> = [
    ['branch', candidates.filter((c) => c.branch === ref)],
    ['name', candidates.filter((c) => c.name === ref)],
    ['id prefix', ref.length >= MIN_PREFIX ? candidates.filter((c) => c.id.startsWith(ref)) : []],
  ];
  for (const [tier, hits] of tiers) {
    if (hits.length === 1) return { ok: true, id: hits[0].id };
    if (hits.length > 1) return { ok: false, error: `"${ref}" is ambiguous (${tier}): ${hits.map((h) => `${h.id.slice(0, 8)} ${h.branch ?? h.name ?? ''}`.trim()).join(', ')} — use the full id` };
  }
  return { ok: false, error: `unknown workspace "${ref}" — no workspace has that id, branch name or handle` };
}
