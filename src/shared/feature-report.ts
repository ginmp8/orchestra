// PLACEHOLDER for #1045's report (frozen interface v1). CONNECT replaces this file with #1045's.
import type { Feature } from './feature-catalogue.ts';

export interface FeatureRow {
  id: string;
  name: string;
  countedSince: string | null;
  lastUse: string | null;
  windows: Record<string, unknown>;
  parts: unknown[];
}
export interface FeatureReport {
  features: FeatureRow[];
  gaps: unknown[];
}

export function buildFeatureReport(_rows: unknown[], catalogue: readonly Feature[], _now: number): FeatureReport {
  return { features: catalogue.map((f) => ({ id: f.id, name: f.name, countedSince: null, lastUse: null, windows: {}, parts: [] })), gaps: [] };
}
