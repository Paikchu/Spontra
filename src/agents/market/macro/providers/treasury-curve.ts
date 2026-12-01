import type { MacroSeriesDefinition } from "../contract.ts";
import { sortAndDedupePoints, type ProviderPoint, type ProviderSeriesResult } from "./types.ts";

const TENOR_COLUMN: Record<string, string> = {
  "3m": "3 Mo",
  "2y": "2 Yr",
  "5y": "5 Yr",
  "10y": "10 Yr",
  "30y": "30 Yr",
};

function parseTreasuryDate(raw: string): string | null {
  const trimmed = raw.trim().replace(/^"|"$/g, "");
  // MM/DD/YYYY
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(trimmed);
  if (m) return `${m[3]}-${m[1]}-${m[2]}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  return null;
}

function splitCsvLine(line: string): string[] {
  return line.split(",").map(cell => cell.trim().replace(/^"|"$/g, ""));
}

async function fetchYearCsv(year: number): Promise<string | null> {
  const url = `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${year}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${year}&page&_format=csv`;
  try {
    const res = await fetch(url, {
      headers: { accept: "text/csv,text/plain,*/*", "user-agent": "Mozilla/5.0 (compatible; Spontra/1.0)" },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  }
}

export async function fetchTreasuryCurveSeries(
  definitions: MacroSeriesDefinition[],
  now: Date,
): Promise<ProviderSeriesResult[]> {
  if (!definitions.length) return [];
  const currentYear = now.getUTCFullYear();
  const years = [currentYear - 1, currentYear];
  const csvTexts = await Promise.all(years.map(y => fetchYearCsv(y)));

  const buckets = new Map<string, ProviderPoint[]>();
  for (const def of definitions) buckets.set(def.providerRef, []);

  let anyCsvOk = false;
  for (const csv of csvTexts) {
    if (!csv) continue;
    const lines = csv.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) continue;
    anyCsvOk = true;
    const headers = splitCsvLine(lines[0]!);
    const dateIdx = headers.findIndex(h => h.toLowerCase() === "date");
    if (dateIdx < 0) continue;

    const colMap = new Map<string, number>();
    for (const [tenor, colName] of Object.entries(TENOR_COLUMN)) {
      const idx = headers.findIndex(h => h.toLowerCase() === colName.toLowerCase());
      if (idx >= 0) colMap.set(tenor, idx);
    }

    for (let i = 1; i < lines.length; i += 1) {
      const cols = splitCsvLine(lines[i]!);
      const isoDate = parseTreasuryDate(cols[dateIdx] ?? "");
      if (!isoDate) continue;
      for (const [tenor, colIdx] of colMap.entries()) {
        const list = buckets.get(tenor);
        if (!list) continue;
        const val = Number(cols[colIdx] ?? "");
        if (Number.isFinite(val)) list.push({ date: isoDate, value: val });
      }
    }
  }

  return definitions.map(def => {
    const pts = sortAndDedupePoints(buckets.get(def.providerRef) ?? []);
    if (!anyCsvOk && pts.length === 0) {
      return { seriesId: def.seriesId, points: [], error: "US Treasury curve CSV unavailable" };
    }
    return { seriesId: def.seriesId, points: pts };
  });
}
