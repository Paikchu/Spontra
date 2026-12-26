import type { InterfaceReadEnv } from "../../types.ts";
import {
  hydrateMacroSignalsFromSnapshot,
  readMacroAdminStatus,
  readMacroSeriesChartDetail,
  selectNotableMacroSignals,
  type MacroSeriesDetailResponse,
} from "../../../foundation/macro/index.ts";

export const MACRO_SERIES_RANGES = ["1m", "3m", "1y", "3y"] as const;
export type MacroSeriesRange = (typeof MACRO_SERIES_RANGES)[number];

/** Pure macro telemetry stage response (no Macro Research Agent report or stageSpec). */
export async function getPublicMacroStage(env: InterfaceReadEnv) {
  if (!env.DB || !env.SEC_FILINGS) {
    throw new Error("Macro telemetry store is not configured.");
  }
  const status = await readMacroAdminStatus({ DB: env.DB, SEC_FILINGS: env.SEC_FILINGS });
  const snap = status.latestSnapshot;
  const hydrated = snap
    ? hydrateMacroSignalsFromSnapshot({
        asOf: snap.asOf,
        summary: snap,
        valuationPack: status.valuationPack,
        rows: status.series,
        harness: status.config,
      })
    : null;
  const signals = hydrated?.signals ?? [];
  return {
    schemaVersion: "macro-stage.v2" as const,
    latestSnapshot: snap,
    series: status.series,
    yieldCurveAnalysis: hydrated?.yieldCurveAnalysis ?? null,
    signals,
    notableSignals: selectNotableMacroSignals(signals),
    latestReport: null,
  };
}

export async function getPublicMacroSeries(
  env: InterfaceReadEnv,
  seriesId: string,
  range: MacroSeriesRange = "3m",
): Promise<MacroSeriesDetailResponse | null> {
  if (!env.DB) throw new Error("Macro telemetry database is not configured.");
  return readMacroSeriesChartDetail({ DB: env.DB }, seriesId, range);
}
