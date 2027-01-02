import { z } from "zod";
import { aiToolEnvironment, effectiveProviderFor, modelFor, reasoningFor } from "../../../ai/config.ts";
import {
  AI_CONSENT_REQUIRED_MESSAGE_ZH,
  hasActiveAiConsent,
} from "../../../foundation/user-profile/index.ts";
import { callWorkerSecModel, type AnalysisEnv } from "../../../operations.ts";
import type {
  PortfolioAiDiagnosis,
  PortfolioMarketContext,
  PortfolioRiskSnapshot,
} from "./contract.ts";

export class AiConsentRequiredError extends Error {
  readonly code = "ai_consent_required";

  constructor(message = AI_CONSENT_REQUIRED_MESSAGE_ZH) {
    super(message);
    this.name = "AiConsentRequiredError";
  }
}

const diagnosisOutputSchema = z.object({
  riskRating: z.enum(["low", "moderate", "elevated", "high"]).default("moderate"),
  headline: z.string().min(1).max(160),
  summary: z.string().min(1).max(1500),
  topRisks: z
    .array(
      z.object({
        severity: z.enum(["high", "medium", "low"]).default("medium"),
        title: z.string().min(1).max(120),
        detail: z.string().min(1).max(500),
        relatedTickers: z.array(z.string()).default([]),
      }),
    )
    .max(6)
    .default([]),
  concentrationFindings: z.array(z.string().min(1).max(300)).max(6).default([]),
  optionAndMarginReview: z.string().max(800).default(""),
  valuationAlignmentNotes: z.string().max(800).default(""),
  macroRegimeAlignmentNotes: z.string().max(800).default(""),
  suggestedActions: z
    .array(
      z.object({
        priority: z.enum(["p1", "p2", "p3"]).default("p2"),
        action: z.string().min(1).max(200),
        rationale: z.string().min(1).max(400),
      }),
    )
    .max(6)
    .default([]),
});

export const PORTFOLIO_DIAGNOSIS_SYSTEM_PROMPT = `你负责为 Spontra 用户解读持仓风险。
你将收到一份在内存中实时归一化并完成确定性计算的组合风控摘要（含多空敞口、集中度、期权名义杠杆、保证金安全边际、压力测试、以及站内研究覆盖情况、宏观与流动性观测指标）。
请严格基于输入数据进行中文专业风控诊断，不得编造未出现在输入中的持仓数量、价格或财务数字。
本工具仅作只读风控研究分析，不得生成自动下单指令。
输出一个合法 JSON 对象，字段如下：
- riskRating: "low" | "moderate" | "elevated" | "high"
- headline: 一句话核心风控结论（<= 60 字）
- summary: 2-4 句整体组合结构、净敞口、杠杆与宏观环境匹配度评估
- topRisks: 数组，每项 { severity: "high"|"medium"|"low", title, detail, relatedTickers }
- concentrationFindings: 字符串数组，分析单票/底层聚合/板块集中度
- optionAndMarginReview: 评估期权权利金与名义敞口、卖方保证金风险与安全边际缓冲
- valuationAlignmentNotes: 估值模块暂未开放，留空字符串 ""
- macroRegimeAlignmentNotes: 结合当前宏观与流动性观测指标（macroReadings）、美债收益率曲线观测数据（如是否倒挂、10Y-2Y/10Y-3M 利差与持续天数）及活跃宏观阈值信号，基于实际数据说明宏观指标变化与本组合仓位、现金比例、融资杠杆、行业暴露及核心持仓估值折现率的关联与不确定性
- suggestedActions: 数组，每项 { priority: "p1"|"p2"|"p3", action, rationale }`;

export function buildPortfolioDiagnosisPayload(
  snapshot: PortfolioRiskSnapshot,
  marketContext: PortfolioMarketContext,
) {
  const observedMarketContext = {
    macroAsOf: marketContext.macroAsOf,
    ...(marketContext.macroReadings ? { macroReadings: marketContext.macroReadings } : {}),
    ...(marketContext.yieldCurveStatus !== undefined ? { yieldCurveStatus: marketContext.yieldCurveStatus } : {}),
    ...(marketContext.yieldCurveInverted !== undefined ? { yieldCurveInverted: marketContext.yieldCurveInverted } : {}),
    ...(marketContext.curveSlope10y2yBps !== undefined ? { curveSlope10y2yBps: marketContext.curveSlope10y2yBps } : {}),
    ...(marketContext.curveSlope10y3mBps !== undefined ? { curveSlope10y3mBps: marketContext.curveSlope10y3mBps } : {}),
    ...(marketContext.curveInversionDays !== undefined ? { curveInversionDays: marketContext.curveInversionDays } : {}),
    ...(marketContext.yieldCurveHeadlineZh !== undefined ? { yieldCurveHeadlineZh: marketContext.yieldCurveHeadlineZh } : {}),
    ...(marketContext.activeMacroSignals ? { activeMacroSignals: marketContext.activeMacroSignals } : {}),
    ...(marketContext.macroStressTests ? { macroStressTests: marketContext.macroStressTests } : {}),
  };

  return {
    asOf: snapshot.asOf,
    baseCurrency: snapshot.baseCurrency,
    exposure: {
      netEquity: snapshot.exposure.netEquity,
      grossExposure: snapshot.exposure.grossExposure,
      netExposure: snapshot.exposure.netExposure,
      cashTotal: snapshot.exposure.cashTotal,
      cashWeightPct: snapshot.exposure.cashWeightPct,
      optionPremiumValue: snapshot.exposure.optionPremiumValue,
      optionNotional: snapshot.exposure.optionNotional,
      top1WeightPct: snapshot.exposure.top1WeightPct,
      top5WeightPct: snapshot.exposure.top5WeightPct,
      hhi: snapshot.exposure.hhi,
      sectorWeights: snapshot.exposure.sectorWeights,
      assetClassWeights: snapshot.exposure.assetClassWeights,
      factorExposures: snapshot.exposure.factorExposures,
      topUnderlyingExposures: snapshot.exposure.underlyingExposures.slice(0, 12),
    },
    margin: snapshot.margin,
    stressTests: snapshot.stressTests,
    marketContext: observedMarketContext,
    topPositions: snapshot.positions.slice(0, 20).map((p) => ({
      ticker: p.ticker,
      displaySymbol: p.displaySymbol,
      assetType: p.assetType,
      estimatedBaseMarketValue: p.estimatedBaseMarketValue,
      currency: p.currency,
      weightPct: p.weightPct,
      unrealizedPnlPct: p.unrealizedPnlPct,
      sector: p.sector,
      optionDetails: p.optionDetails,
      researchLink: p.researchLink,
    })),
  };
}

export async function generatePortfolioAiDiagnosis(input: {
  env: AnalysisEnv;
  snapshot: PortfolioRiskSnapshot;
  marketContext: PortfolioMarketContext;
  userId?: string;
  fetcher?: typeof fetch;
}): Promise<PortfolioAiDiagnosis> {
  if (input.userId !== undefined) {
    const consented = await hasActiveAiConsent(input.env.DB, input.userId);
    if (!consented) {
      throw new AiConsentRequiredError();
    }
  }
  const aiEnv = await aiToolEnvironment(input.env);
  const model = modelFor(aiEnv, "portfolio-risk");
  const reasoning = reasoningFor(aiEnv, "portfolio-risk");
  const provider = effectiveProviderFor(aiEnv, "portfolio-risk");

  const payloadForModel = buildPortfolioDiagnosisPayload(input.snapshot, input.marketContext);

  const raw = await callWorkerSecModel(
    aiEnv,
    input.fetcher ?? fetch,
    "portfolio-risk-diagnosis",
    PORTFOLIO_DIAGNOSIS_SYSTEM_PROMPT,
    payloadForModel,
    model,
    60_000,
    {
      providerId: provider,
      reasoning,
      kind: "portfolio-risk",
      runId: `diag-${Date.now()}`,
    },
  );

  const parsed = diagnosisOutputSchema.parse(raw);
  const createdAt = new Date().toISOString();

  return {
    diagnosisId: `diag_${crypto.randomUUID()}`,
    asOf: input.snapshot.asOf,
    createdAt,
    model,
    provider,
    riskRating: parsed.riskRating,
    headline: parsed.headline,
    summary: parsed.summary,
    topRisks: parsed.topRisks,
    concentrationFindings: parsed.concentrationFindings,
    optionAndMarginReview: parsed.optionAndMarginReview,
    valuationAlignmentNotes: parsed.valuationAlignmentNotes,
    macroRegimeAlignmentNotes: parsed.macroRegimeAlignmentNotes,
    suggestedActions: parsed.suggestedActions,
  };
}
