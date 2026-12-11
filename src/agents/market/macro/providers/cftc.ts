import type { MacroSeriesDefinition } from "../contract.ts";
import { sortAndDedupePoints, type ProviderPoint, type ProviderSeriesResult } from "./types.ts";

const CFTC_TIMEOUT_MS = 14_000;

type TffRow = {
  cftc_contract_market_code?: string;
  report_date_as_yyyy_mm_dd?: string;
  lev_money_positions_long?: string;
  lev_money_positions_short?: string;
};

type DisaggRow = {
  cftc_contract_market_code?: string;
  report_date_as_yyyy_mm_dd?: string;
  m_money_positions_long_all?: string;
  m_money_positions_short_all?: string;
};

function parseCftcRef(providerRef: string): { kind: "tff" | "disagg"; code: string } | null {
  if (providerRef.startsWith("tff:")) return { kind: "tff", code: providerRef.slice(4) };
  if (providerRef.startsWith("disagg:")) return { kind: "disagg", code: providerRef.slice(7) };
  return null;
}

/** Fetches CFTC Commitments of Traders (TFF Leveraged Funds & Disaggregated Managed Money) positioning. */
export async function fetchCftcMacroSeries(
  definitions: MacroSeriesDefinition[],
  now: Date,
  appToken?: string,
): Promise<ProviderSeriesResult[]> {
  if (!definitions.length) return [];
  const todayIso = now.toISOString().slice(0, 10);
  const startIso = new Date(now.getTime() - 420 * 86_400_000).toISOString().slice(0, 10);
  const headers: Record<string, string> = { accept: "application/json", "user-agent": "spontra-analysis/1.0" };
  if (appToken?.trim()) headers["X-App-Token"] = appToken.trim();

  const tffDefs: Array<{ def: MacroSeriesDefinition; code: string }> = [];
  const disaggDefs: Array<{ def: MacroSeriesDefinition; code: string }> = [];
  const results: ProviderSeriesResult[] = [];

  for (const def of definitions) {
    const parsed = parseCftcRef(def.providerRef);
    if (!parsed) {
      results.push({ seriesId: def.seriesId, points: [], error: `Unsupported CFTC ref: ${def.providerRef}` });
    } else if (parsed.kind === "tff") {
      tffDefs.push({ def, code: parsed.code });
    } else {
      disaggDefs.push({ def, code: parsed.code });
    }
  }

  const fetchTff = async () => {
    if (!tffDefs.length) return;
    const codes = tffDefs.map(item => `'${item.code}'`).join(",");
    const qs = new URLSearchParams({
      $select: "cftc_contract_market_code,report_date_as_yyyy_mm_dd,lev_money_positions_long,lev_money_positions_short",
      $where: `cftc_contract_market_code in(${codes}) AND report_date_as_yyyy_mm_dd >= '${startIso}'`,
      $order: "report_date_as_yyyy_mm_dd DESC",
      $limit: "1000",
    });
    try {
      const res = await fetch(`https://publicreporting.cftc.gov/resource/yw9f-hn96.json?${qs.toString()}`, {
        headers,
        signal: AbortSignal.timeout(CFTC_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = (await res.json()) as TffRow[];
      const grouped = new Map<string, ProviderPoint[]>();
      for (const row of rows) {
        const code = row.cftc_contract_market_code?.trim();
        const date = row.report_date_as_yyyy_mm_dd?.slice(0, 10);
        const longPos = Number(row.lev_money_positions_long);
        const shortPos = Number(row.lev_money_positions_short);
        if (!code || !date || date > todayIso || !Number.isFinite(longPos) || !Number.isFinite(shortPos)) continue;
        const list = grouped.get(code) ?? [];
        list.push({ date, value: longPos - shortPos });
        grouped.set(code, list);
      }
      for (const { def, code } of tffDefs) {
        results.push({ seriesId: def.seriesId, points: sortAndDedupePoints(grouped.get(code) ?? []) });
      }
    } catch (error) {
      const msg = `CFTC TFF fetch failed: ${error instanceof Error ? error.message : String(error)}`;
      for (const { def } of tffDefs) results.push({ seriesId: def.seriesId, points: [], error: msg });
    }
  };

  const fetchDisagg = async () => {
    if (!disaggDefs.length) return;
    const codes = disaggDefs.map(item => `'${item.code}'`).join(",");
    const qs = new URLSearchParams({
      $select: "cftc_contract_market_code,report_date_as_yyyy_mm_dd,m_money_positions_long_all,m_money_positions_short_all",
      $where: `cftc_contract_market_code in(${codes}) AND report_date_as_yyyy_mm_dd >= '${startIso}'`,
      $order: "report_date_as_yyyy_mm_dd DESC",
      $limit: "800",
    });
    try {
      const res = await fetch(`https://publicreporting.cftc.gov/resource/kh3c-gbw2.json?${qs.toString()}`, {
        headers,
        signal: AbortSignal.timeout(CFTC_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rows = (await res.json()) as DisaggRow[];
      const grouped = new Map<string, ProviderPoint[]>();
      for (const row of rows) {
        const code = row.cftc_contract_market_code?.trim();
        const date = row.report_date_as_yyyy_mm_dd?.slice(0, 10);
        const longPos = Number(row.m_money_positions_long_all);
        const shortPos = Number(row.m_money_positions_short_all);
        if (!code || !date || date > todayIso || !Number.isFinite(longPos) || !Number.isFinite(shortPos)) continue;
        const list = grouped.get(code) ?? [];
        list.push({ date, value: longPos - shortPos });
        grouped.set(code, list);
      }
      for (const { def, code } of disaggDefs) {
        results.push({ seriesId: def.seriesId, points: sortAndDedupePoints(grouped.get(code) ?? []) });
      }
    } catch (error) {
      const msg = `CFTC Disaggregated fetch failed: ${error instanceof Error ? error.message : String(error)}`;
      for (const { def } of disaggDefs) results.push({ seriesId: def.seriesId, points: [], error: msg });
    }
  };

  await Promise.all([fetchTff(), fetchDisagg()]);
  return results;
}
