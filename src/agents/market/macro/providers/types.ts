import type { MacroSeriesDefinition } from "../contract.ts";

export type ProviderPoint = {
  date: string;
  value: number;
};

export type ProviderSeriesResult = {
  seriesId: string;
  points: ProviderPoint[];
  error?: string;
};

export type ProviderFetchContext = {
  fredApiKey?: string;
  now: Date;
  definitions: MacroSeriesDefinition[];
};

export function sortAndDedupePoints(points: ProviderPoint[]): ProviderPoint[] {
  const byDate = new Map<string, number>();
  for (const point of points) {
    if (!point.date || !Number.isFinite(point.value)) continue;
    byDate.set(point.date, Number(point.value.toFixed(6)));
  }
  return [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, value]) => ({ date, value }));
}
