// PLACEHOLDER for #1045's catalogue (frozen interface v1): only the 11 mécanismes. CONNECT replaces this file with #1045's.

export type FeatureSurface = 'host' | 'frontend' | 'cli' | 'phone' | 'slack';
export interface Feature {
  id: string;
  name: string;
  group: string;
  mechanism: boolean;
  safetyNet: boolean;
  parts: { surface: FeatureSurface; name: string; kind: 'act' | 'background' }[];
}

const m = (id: string, name: string, safetyNet = false): Feature => ({ id, name, group: safetyNet ? 'safety-nets' : 'mechanisms', mechanism: true, safetyNet, parts: [] });

export const FEATURE_CATALOGUE: readonly Feature[] = [
  m('veille', 'Veille'),
  m('reveil', 'Réveil'),
  m('relance', 'Relance'),
  m('vague-endormie', 'Vague endormie'),
  m('reprise-automatique', 'Reprise automatique'),
  m('quota-limit-resume', 'quota-limit resume'),
  m('avis-de-fin-de-boucle', 'Avis de fin de boucle'),
  m('admission-memory-pause', 'Admission and memory Pause', true),
  m('plafond-memoire', 'Plafond mémoire', true),
  m('docker-limits', 'Docker limits', true),
  m('automatic-restarts-cleanups', 'automatic restarts and cleanups', true),
];

export function partOf(surface: FeatureSurface, name: string): { feature: string; part: string; kind: 'act' | 'background' | 'plumbing' } | undefined {
  for (const f of FEATURE_CATALOGUE) for (const p of f.parts) if (p.surface === surface && p.name === name) return { feature: f.id, part: p.name, kind: p.kind };
  return undefined;
}
