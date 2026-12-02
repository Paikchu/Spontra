import {
  CAPITAL_FLOW_SERIES_RANGES,
  readCapitalFlowSeries,
  readCompiledCapitalFlowStage,
  type CapitalFlowSeriesDetailResponse,
  type CapitalFlowSeriesRange,
  type CompiledCapitalFlowStageResponse,
} from "../../../agents/market/capital-flow/index.ts";
import type { PublicResearchEnv } from "../../../agents/market/shared/index.ts";
import type { Locale } from "../../../lib/locale.ts";
import type { InterfaceReadEnv } from "../../types.ts";

export { CAPITAL_FLOW_SERIES_RANGES, type CapitalFlowSeriesRange };

/** Read the compiled public capital-flow stage for the requested locale. */
export async function getPublicCapitalFlowStage(
  env: InterfaceReadEnv,
  locale: Locale | null = null,
  target?: { reportId?: string; version?: string },
): Promise<CompiledCapitalFlowStageResponse> {
  const lang = locale === "zh-CN" ? "zh-CN" : "en";
  return readCompiledCapitalFlowStage(env as unknown as PublicResearchEnv, {
    lang,
    reportId: target?.reportId,
    version: target?.version,
  });
}

/** Read a single capital-flow series detail and its decomposed components. */
export async function getPublicCapitalFlowSeries(
  env: InterfaceReadEnv,
  seriesId: string,
  range: CapitalFlowSeriesRange = "3m",
): Promise<CapitalFlowSeriesDetailResponse | null> {
  return readCapitalFlowSeries(env as unknown as PublicResearchEnv, seriesId, range);
}
