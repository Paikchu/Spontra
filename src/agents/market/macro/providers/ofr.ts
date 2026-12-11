import type { MacroSeriesDefinition } from "../contract.ts";
import { sortAndDedupePoints, type ProviderPoint, type ProviderSeriesResult } from "./types.ts";

const OFR_TIMEOUT_MS = 12_000;
const OFR_HF_BASE = "https://data.financialresearch.gov/hf/v1";
const OFR_V1_BASE = "https://data.financialresearch.gov/v1";

type OfrTuple = [string, number | null];

async function fetchOfrMnemonic(
  baseUrl: string,
  mnemonic: string,
  startDate: string | null,
  todayIso: string,
): Promise<{ points: ProviderPoint[] } | { error: string }> {
  const qs = new URLSearchParams({ mnemonic });
  if (startDate) qs.set("start_date", startDate);
  const url = `${baseUrl}/series/timeseries?${qs.toString()}`;
  const res = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "spontra-analysis/1.0" },
    signal: AbortSignal.timeout(OFR_TIMEOUT_MS),
  });
  const rawText = await res.text();
  if (!res.ok || /Invalid mnemonic/i.test(rawText)) {
    return { error: `OFR ${mnemonic}: ${res.ok ? rawText.trim().slice(0, 120) : `HTTP ${res.status}`}` };
  }
  const parsed = JSON.parse(rawText) as unknown;
  if (!Array.isArray(parsed)) {
    return { error: `OFR ${mnemonic}: unexpected payload shape` };
  }
  const points: ProviderPoint[] = [];
  for (const row of parsed as OfrTuple[]) {
    if (!Array.isArray(row) || typeof row[0] !== "string" || typeof row[1] !== "number" || !Number.isFinite(row[1])) continue;
    const date = row[0].slice(0, 10);
    if (date <= todayIso) points.push({ date, value: row[1] });
  }
  return { points: sortAndDedupePoints(points).slice(-450) };
}

const DIRECT_OFR_SPECS: Record<string, { baseUrl: string; mnemonic: string; windowed: boolean; scale: number }> = {
  ficc_sponsored_repo: { baseUrl: OFR_HF_BASE, mnemonic: "FICC-SPONSORED_REPO_VOL", windowed: true, scale: 1e9 },
  pd_treasury_repo: { baseUrl: OFR_V1_BASE, mnemonic: "NYPD-PD_RP_T_TOT-A", windowed: false, scale: 1e9 },
  scoos_tightening: { baseUrl: OFR_HF_BASE, mnemonic: "SCOOS-TIGHTENING", windowed: false, scale: 1 },
};

/** Fetches Office of Financial Research (OFR) Short-Term Funding & Hedge Fund Monitor series. */
export async function fetchOfrMacroSeries(
  definitions: MacroSeriesDefinition[],
  now: Date,
): Promise<ProviderSeriesResult[]> {
  if (!definitions.length) return [];
  const todayIso = now.toISOString().slice(0, 10);
  const startDate = new Date(now.getTime() - 420 * 86_400_000).toISOString().slice(0, 10);

  return Promise.all(definitions.map(async (def): Promise<ProviderSeriesResult> => {
    try {
      if (def.providerRef === "hf_gross_leverage") {
        const [gneRes, navRes] = await Promise.all([
          fetchOfrMnemonic(OFR_HF_BASE, "FPF-ALLQHF_GNE_SUM", null, todayIso),
          fetchOfrMnemonic(OFR_HF_BASE, "FPF-ALLQHF_NAV_SUM", null, todayIso),
        ]);
        if ("error" in gneRes || "error" in navRes) {
          const message = ("error" in gneRes ? gneRes.error : "") || ("error" in navRes ? navRes.error : "OFR Form PF unavailable");
          return { seriesId: def.seriesId, points: [], error: message };
        }
        const navByDate = new Map(navRes.points.map(p => [p.date, p.value]));
        const leveragePts: ProviderPoint[] = [];
        for (const pt of gneRes.points) {
          const nav = navByDate.get(pt.date);
          if (nav && nav > 0) {
            leveragePts.push({ date: pt.date, value: Number((pt.value / nav).toFixed(3)) });
          }
        }
        return { seriesId: def.seriesId, points: sortAndDedupePoints(leveragePts) };
      }

      const spec = DIRECT_OFR_SPECS[def.providerRef];
      if (!spec) {
        return { seriesId: def.seriesId, points: [], error: `Unsupported OFR ref: ${def.providerRef}` };
      }
      const res = await fetchOfrMnemonic(spec.baseUrl, spec.mnemonic, spec.windowed ? startDate : null, todayIso);
      if ("error" in res) {
        return { seriesId: def.seriesId, points: [], error: res.error };
      }
      const scaled = res.points.map(pt => ({
        date: pt.date,
        value: Number((pt.value / spec.scale).toFixed(4)),
      }));
      return { seriesId: def.seriesId, points: scaled };
    } catch (error) {
      return {
        seriesId: def.seriesId,
        points: [],
        error: `OFR ${def.providerRef} failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }));
}
