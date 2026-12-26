import type { MacroSeriesDefinition } from "../contract.ts";
import { sortAndDedupePoints, type ProviderPoint, type ProviderSeriesResult } from "./types.ts";

function parseFredRef(providerRef: string): { fredCode: string; transform: "level" | "yoy" } {
  if (providerRef.endsWith("_YOY")) {
    return { fredCode: providerRef.slice(0, -4), transform: "yoy" };
  }
  return { fredCode: providerRef, transform: "level" };
}

function isoDateYearsAgo(now: Date, years: number): string {
  const d = new Date(now.getTime());
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d.toISOString().slice(0, 10);
}

function parseFredCsv(csv: string): ProviderPoint[] {
  const lines = csv.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const points: ProviderPoint[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const [date, rawVal] = lines[i]!.split(",");
    if (!date || !rawVal || rawVal === ".") continue;
    const value = Number(rawVal);
    if (Number.isFinite(value)) points.push({ date, value });
  }
  return sortAndDedupePoints(points);
}

function computeYoYFromLevels(points: ProviderPoint[], frequency: MacroSeriesDefinition["frequency"]): ProviderPoint[] {
  if (points.length < 5) return [];
  const targetDays = 365;
  const minGap = frequency === "quarterly" ? 300 : 330;
  const maxGap = 400;
  const out: ProviderPoint[] = [];

  for (let i = 0; i < points.length; i += 1) {
    const cur = points[i]!;
    const curMs = Date.parse(cur.date);
    let bestPrior: ProviderPoint | null = null;
    let bestDiff = Infinity;
    for (let j = i - 1; j >= 0; j -= 1) {
      const prev = points[j]!;
      const days = (curMs - Date.parse(prev.date)) / 86_400_000;
      if (days < minGap) continue;
      if (days > maxGap) break;
      const diff = Math.abs(days - targetDays);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestPrior = prev;
      }
    }
    if (bestPrior && bestPrior.value > 0) {
      const yoy = ((cur.value / bestPrior.value) - 1) * 100;
      if (Number.isFinite(yoy)) out.push({ date: cur.date, value: Number(yoy.toFixed(4)) });
    }
  }
  return out;
}

async function readFredObservations(fredCode: string, startDate: string, apiKey: string) {
  const url = `https://api.stlouisfed.org/fred/series/observations?series_id=${encodeURIComponent(fredCode)}&api_key=${encodeURIComponent(apiKey)}&file_type=json&observation_start=${startDate}`;
  const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) return null;
  const { observations } = await response.json() as { observations?: Array<{ date?: string; value?: string }> };
  const points: ProviderPoint[] = [];
  for (const entry of observations ?? []) {
    if (!entry.date || !entry.value || entry.value === ".") continue;
    const value = Number(entry.value);
    if (Number.isFinite(value)) points.push({ date: entry.date, value });
  }
  return sortAndDedupePoints(points);
}

async function fetchFredSingleCode(fredCode: string, startDate: string, apiKey?: string): Promise<{ points: ProviderPoint[]; error?: string }> {
  const key = apiKey?.trim();
  const points = key ? await readFredObservations(fredCode, startDate, key).catch(() => null) : null;
  if (points) return { points };
  return fetchPublicFredCsv(fredCode, startDate);
}

async function fetchPublicFredCsv(fredCode: string, startDate: string): Promise<{ points: ProviderPoint[]; error?: string }> {
  const csvUrl = `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${encodeURIComponent(fredCode)}&cosd=${startDate}`;
  let lastError = "FRED request failed";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await fetch(csvUrl, {
        headers: { accept: "text/csv,text/plain,*/*", "user-agent": "Mozilla/5.0 (compatible; Spontra/1.0)" },
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok) {
        const text = await res.text();
        return { points: parseFredCsv(text) };
      }
      lastError = `FRED HTTP ${res.status}`;
      if (res.status !== 429 && res.status < 500) {
        return { points: [], error: lastError };
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    if (attempt === 0) {
      await new Promise(resolve => setTimeout(resolve, 350));
    }
  }
  return { points: [], error: lastError };
}

export async function fetchFredMacroSeries(
  definitions: MacroSeriesDefinition[],
  now: Date,
  fredApiKey?: string,
): Promise<ProviderSeriesResult[]> {
  const rawStart = isoDateYearsAgo(now, 5);
  const todayIso = now.toISOString().slice(0, 10);
  const codeCache = new Map<string, Promise<{ points: ProviderPoint[]; error?: string }>>();

  const results: ProviderSeriesResult[] = [];
  for (let i = 0; i < definitions.length; i += 5) {
    const batch = definitions.slice(i, i + 5);
    const batchResults = await Promise.all(batch.map(async (def): Promise<ProviderSeriesResult> => {
      const { fredCode, transform } = parseFredRef(def.providerRef);
      let pending = codeCache.get(fredCode);
      if (!pending) {
        pending = fetchFredSingleCode(fredCode, rawStart, fredApiKey);
        codeCache.set(fredCode, pending);
      }
      const raw = await pending;
      if (raw.error && !raw.points.length) {
        return { seriesId: def.seriesId, points: [], error: raw.error };
      }
      const observed = raw.points.filter(p => p.date <= todayIso);
      let points = transform === "yoy"
        ? computeYoYFromLevels(observed, def.frequency)
        : observed;

      if (def.displayScale && def.displayScale !== 1) {
        points = points.map(p => ({ date: p.date, value: Number((p.value * def.displayScale!).toFixed(6)) }));
      }
      return { seriesId: def.seriesId, points: sortAndDedupePoints(points) };
    }));
    results.push(...batchResults);
  }
  return results;
}
