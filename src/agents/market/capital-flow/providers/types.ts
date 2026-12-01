export type ObservedPointInput = {
  obsDate: string;
  value: number;
  availableAt?: string;
};

export type SeriesBatchOutput = {
  seriesId: string;
  provider: string;
  points: ObservedPointInput[];
  rawKey: string | null;
  contentHash: string | null;
  error?: string;
};

export type ProviderSyncError = {
  seriesId?: string;
  provider: string;
  message: string;
};

export type ProviderSyncResult = {
  series: SeriesBatchOutput[];
  errors: ProviderSyncError[];
};

export type RawArchiveWriter = (pathSuffix: string, body: string, contentType?: string) => Promise<{ key: string; contentHash: string }>;

export function sortAndDedupePoints(points: ObservedPointInput[]): ObservedPointInput[] {
  const byDate = new Map<string, ObservedPointInput>();
  for (const pt of points) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(pt.obsDate)) continue;
    if (!Number.isFinite(pt.value)) continue;
    byDate.set(pt.obsDate, pt);
  }
  return [...byDate.values()].sort((a, b) => a.obsDate.localeCompare(b.obsDate));
}

export function isoDateFromTimestamp(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}
