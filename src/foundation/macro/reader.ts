import type {
  MacroAdminSeriesPointsResponse,
  MacroAdminStatusResponse,
  MacroSeriesDetailResponse,
  MacroSeriesPointsRange,
} from "./contract.ts";
import { hydrateMacroSignalsFromSnapshot } from "./monitors.ts";
import { hydrateMacroValuationPack, type MacroSnapshotEnv } from "./snapshot.ts";
import {
  ensureMacroSeriesCatalogSeeded,
  listMacroSeriesRows,
  listRecentMacroSyncRuns,
  readLatestMacroSnapshotRecord,
  readMacroHarnessConfig,
  readMacroSeriesDetail,
  readMacroSeriesPointsBatch,
} from "./store.ts";

function requireSnapEnv(env: { DB?: D1Database; SEC_FILINGS: MacroSnapshotEnv["SEC_FILINGS"] }): MacroSnapshotEnv {
  if (!env.DB) throw new Error("Macro D1 database binding is missing.");
  return { DB: env.DB, SEC_FILINGS: env.SEC_FILINGS };
}

let catalogSeededChecked = false;

async function ensureMacroCatalogReady(db: D1Database): Promise<void> {
  if (catalogSeededChecked) return;
  let hasRow = false;
  try {
    const res = await db.prepare("SELECT 1 AS ok FROM macro_series LIMIT 1").all<{ ok: number }>();
    hasRow = Boolean(res?.results?.length);
  } catch {
    hasRow = false;
  }
  if (!hasRow) {
    await ensureMacroSeriesCatalogSeeded(db);
  }
  catalogSeededChecked = true;
}

export async function readMacroSeriesChartDetail(
  env: { DB?: D1Database },
  seriesId: string,
  range: "1m" | "3m" | "1y" | "3y" = "3m",
): Promise<MacroSeriesDetailResponse | null> {
  if (!env.DB) throw new Error("Macro D1 database binding is missing.");
  await ensureMacroCatalogReady(env.DB);
  return readMacroSeriesDetail(env.DB, seriesId, range);
}

export async function readMacroAdminSeriesPoints(
  env: { DB?: D1Database },
  range: MacroSeriesPointsRange = "1y",
): Promise<MacroAdminSeriesPointsResponse> {
  if (!env.DB) throw new Error("Macro D1 database binding is missing.");
  await ensureMacroCatalogReady(env.DB);
  return readMacroSeriesPointsBatch(env.DB, range);
}

export async function readMacroAdminStatus(
  env: { DB?: D1Database; SEC_FILINGS: MacroSnapshotEnv["SEC_FILINGS"] },
): Promise<MacroAdminStatusResponse> {
  const sEnv = requireSnapEnv(env);
  await ensureMacroCatalogReady(sEnv.DB);
  const [config, latestSnapshotRec, series, recentRuns] = await Promise.all([
    readMacroHarnessConfig(sEnv.DB),
    readLatestMacroSnapshotRecord(sEnv.DB),
    listMacroSeriesRows(sEnv.DB),
    listRecentMacroSyncRuns(sEnv.DB, 12),
  ]);

  const todayIso = new Date().toISOString().slice(0, 10);
  const safeSeriesAsOf = series
    .map(s => s.latestDate)
    .filter((d): d is string => Boolean(d))
    .filter(d => d <= todayIso)
    .sort()
    .at(-1) ?? todayIso;
  const hydrated = latestSnapshotRec
    ? hydrateMacroSignalsFromSnapshot({
        asOf: latestSnapshotRec.summary.asOf <= todayIso ? latestSnapshotRec.summary.asOf : safeSeriesAsOf,
        summary: latestSnapshotRec.summary,
        valuationPack: latestSnapshotRec.valuationPack,
        rows: series,
        harness: config,
      })
    : null;
  const latestSnapshot = latestSnapshotRec
    ? {
        ...latestSnapshotRec.summary,
        asOf: latestSnapshotRec.summary.asOf <= todayIso ? latestSnapshotRec.summary.asOf : safeSeriesAsOf,
        yieldCurveAnalysis: hydrated?.yieldCurveAnalysis ?? latestSnapshotRec.summary.yieldCurveAnalysis ?? null,
        signals: hydrated?.signals ?? latestSnapshotRec.summary.signals ?? [],
      }
    : null;
  const valuationPack = latestSnapshotRec
    ? hydrateMacroValuationPack({
        pack: latestSnapshotRec.valuationPack,
        summary: latestSnapshot,
        asOf: latestSnapshotRec.valuationPack.asOf <= todayIso
          ? latestSnapshotRec.valuationPack.asOf
          : safeSeriesAsOf,
      })
    : null;

  return {
    config,
    latestSnapshot,
    valuationPack,
    series,
    recentRuns,
    latestReport: null,
  };
}
