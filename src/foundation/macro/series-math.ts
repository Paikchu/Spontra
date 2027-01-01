import type { MacroSeriesRow } from "./contract.ts";
import type { ProviderPoint } from "./providers/types.ts";

export function round(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function rowVal(byId: Map<string, MacroSeriesRow>, seriesId: string): number | null {
  const row = byId.get(seriesId);
  return row && typeof row.latestValue === "number" && Number.isFinite(row.latestValue) ? row.latestValue : null;
}

export function positiveRatio(value: number | null): number | null {
  return value !== null && Number.isFinite(value) && value > 0 ? value : null;
}

export function toUtcDayMs(iso: string): number {
  return Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
}

export function daysBetween(olderIso: string, newerIso: string): number {
  return Math.round((toUtcDayMs(newerIso) - toUtcDayMs(olderIso)) / 86_400_000);
}

export function lookbackDelta(points: ProviderPoint[] | undefined, minDays: number, maxDays: number): number | null {
  if (!points || points.length < 2) return null;
  const latest = points[points.length - 1]!;
  for (let i = points.length - 2; i >= 0; i -= 1) {
    const candidate = points[i]!;
    const gap = daysBetween(candidate.date, latest.date);
    if (gap < minDays) continue;
    if (gap <= maxDays) return round(latest.value - candidate.value, 4);
    return null;
  }
  return null;
}

export function fiveDayDelta(points: ProviderPoint[] | undefined): number | null {
  if (!points || points.length < 2) return null;
  const latest = points[points.length - 1]!;
  const targetMs = toUtcDayMs(latest.date) - 5 * 86_400_000;
  let ref = points[Math.max(0, points.length - 6)]!;
  for (let i = points.length - 2; i >= 0; i -= 1) {
    if (toUtcDayMs(points[i]!.date) <= targetMs) {
      ref = points[i]!;
      break;
    }
  }
  return round(latest.value - ref.value, 4);
}
