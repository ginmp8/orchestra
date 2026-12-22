// STAND-IN for #1045's module (interface v1), only the parts #1047 reads. Replaced by #1045's file at CONNECT.

export interface FeaturePart {
  surface: 'host' | 'frontend' | 'cli' | 'phone' | 'slack';
  name: string;
  kind: 'act' | 'background';
}
export interface Feature {
  id: string;
  name: string;
  group: string;
  mechanism: boolean;
  safetyNet: boolean;
  parts: FeaturePart[];
}

const f = (id: string, name: string, parts: FeaturePart[]): Feature => ({ id, name, group: 'stand-in', mechanism: false, safetyNet: false, parts });
const act = (surface: FeaturePart['surface'], name: string): FeaturePart => ({ surface, name, kind: 'act' });

export const FEATURE_CATALOGUE: readonly Feature[] = [
  f('create-workspace', 'Create a workspace', [act('phone', '/mobile/launch'), act('slack', '/slack/start')]),
  f('archive-delete', 'Archive / delete', [act('phone', '/mobile/archive')]),
  f('send-message', 'Send a message', [act('phone', '/mobile/send'), act('slack', '/slack/send')]),
  f('interrupt', 'Interrupt', [act('phone', '/mobile/interrupt')]),
  f('rewind', 'Rewind', [act('phone', '/mobile/rewind')]),
  f('answer-requests', 'Answer questions and permissions', [act('phone', '/mobile/answer'), act('phone', '/mobile/permission'), act('slack', '/slack/answer')]),
  f('mobile-access', 'Accès mobile', [act('phone', '/mobile/relaunch')]),
  f('slack-bot', 'Bot Slack', []),
];

export function partOf(surface: FeaturePart['surface'], name: string): { feature: string; part: string; kind: 'act' | 'background' | 'plumbing' } | undefined {
  for (const feature of FEATURE_CATALOGUE) {
    const p = feature.parts.find((x) => x.surface === surface && x.name === name);
    if (p) return { feature: feature.id, part: p.name, kind: p.kind };
  }
  return undefined;
}
