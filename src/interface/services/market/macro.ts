import type { InterfaceReadEnv } from "../../types.ts";
import {
  readCompiledMacroStage,
  readCurrentMacroValuationPack,
  readMacroSeriesChartDetail,
  type MacroSeriesDetailResponse,
  type MacroSnapshotEnv,
  type MacroStageResponse,
  type MacroValuationPack,
} from "../../../agents/market/macro/index.ts";

export const MACRO_SERIES_RANGES = ["1m", "3m", "1y", "3y"] as const;
export type MacroSeriesRange = (typeof MACRO_SERIES_RANGES)[number];

function requireMacroStores(env: InterfaceReadEnv): MacroSnapshotEnv {
  if (!env.DB || !env.SEC_FILINGS) {
    throw new Error("Macro telemetry store is not configured.");
  }
  return { DB: env.DB, SEC_FILINGS: env.SEC_FILINGS };
}

export async function getPublicMacroStage(
  env: InterfaceReadEnv,
  locale: string | null = null,
  target?: { reportId?: string; version?: string },
): Promise<MacroStageResponse> {
  return readCompiledMacroStage(requireMacroStores(env), locale, target);
}

export async function getPublicMacroSeries(
  env: InterfaceReadEnv,
  seriesId: string,
  range: MacroSeriesRange = "3m",
): Promise<MacroSeriesDetailResponse | null> {
  if (!env.DB) throw new Error("Macro telemetry database is not configured.");
  return readMacroSeriesChartDetail({ DB: env.DB }, seriesId, range);
}

export async function getPublicMacroValuationPack(
  env: InterfaceReadEnv,
): Promise<MacroValuationPack> {
  return readCurrentMacroValuationPack(requireMacroStores(env));
}
