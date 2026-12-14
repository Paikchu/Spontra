import { z } from "zod";
import { aiToolEnvironment, effectiveProviderFor, modelFor, reasoningFor } from "../../../ai/config.ts";
import { callWorkerSecModel, type AnalysisEnv } from "../../../operations.ts";
import type {
  PortfolioAiDiagnosis,
  PortfolioMarketContext,
  PortfolioRiskSnapshot,
} from "./contract.ts";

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

const SYSTEM_PROMPT = `你是 Spontra 的专业机构级仓位风控顾问（Portfolio & Risk Control Agent）。
你将收到一份在内存中实时归一化并完成确定性计算的组合风控摘要（含多空敞口、集中度、期权名义杠杆、保证金安全边际、压力测试、以及与 Spontra 站内估值研报/宏观与流动性体制的交叉映射）。
请严格基于输入数据进行中文专业风控诊断，不得编造未出现在输入中的持仓数量、价格或财务数字。
本工具仅作只读风控研究分析，不得生成自动下单指令。
输出一个合法 JSON 对象，字段如下：
- riskRating: "low" | "moderate" | "elevated" | "high"
- headline: 一句话核心风控结论（<= 60 字）
- summary: 2-4 句整体组合结构、净敞口、杠杆与宏观环境匹配度评估
- topRisks: 数组，每项 { severity: "high"|"medium"|"low", title, detail, relatedTickers }
- concentrationFindings: 字符串数组，分析单票/底层聚合/板块集中度
- optionAndMarginReview: 评估期权权利金与名义敞口、卖方保证金风险与安全边际缓冲
- valuationAlignmentNotes: 结合 Spontra 站内已覆盖标的的合理估值区间位置（below/within/above），指出高估重仓或低估加仓机会
- macroRegimeAlignmentNotes: 结合当前宏观体制、流动性体制、美债收益率曲线状态（如是否倒挂、10Y-2Y/10Y-3M 利差与持续天数）及活跃宏观预警信号，明确说明宏观变化对本组合仓位、现金比例、融资杠杆、行业暴露及核心持仓估值折现率的影响
- suggestedActions: 数组，每项 { priority: "p1"|"p2"|"p3", action, rationale }`;

export async function generatePortfolioAiDiagnosis(input: {
  env: AnalysisEnv;
  snapshot: PortfolioRiskSnapshot;
  marketContext: PortfolioMarketContext;
  fetcher?: typeof fetch;
}): Promise<PortfolioAiDiagnosis> {
  const aiEnv = await aiToolEnvironment(input.env);
  const model = modelFor(aiEnv, "portfolio-risk");
  const reasoning = reasoningFor(aiEnv, "portfolio-risk");
  const provider = effectiveProviderFor(aiEnv, "portfolio-risk");

  const payloadForModel = {
    asOf: input.snapshot.asOf,
    baseCurrency: input.snapshot.baseCurrency,
    exposure: {
      netEquity: input.snapshot.exposure.netEquity,
      grossExposure: input.snapshot.exposure.grossExposure,
      netExposure: input.snapshot.exposure.netExposure,
      cashTotal: input.snapshot.exposure.cashTotal,
      cashWeightPct: input.snapshot.exposure.cashWeightPct,
      optionPremiumValue: input.snapshot.exposure.optionPremiumValue,
      optionNotional: input.snapshot.exposure.optionNotional,
      top1WeightPct: input.snapshot.exposure.top1WeightPct,
      top5WeightPct: input.snapshot.exposure.top5WeightPct,
      hhi: input.snapshot.exposure.hhi,
      sectorWeights: input.snapshot.exposure.sectorWeights,
      assetClassWeights: input.snapshot.exposure.assetClassWeights,
      factorExposures: input.snapshot.exposure.factorExposures,
      topUnderlyingExposures: input.snapshot.exposure.underlyingExposures.slice(0, 12),
    },
    margin: input.snapshot.margin,
    stressTests: input.snapshot.stressTests,
    marketContext: input.marketContext,
    topPositions: input.snapshot.positions.slice(0, 20).map((p) => ({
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

  const raw = await callWorkerSecModel(
    aiEnv,
    input.fetcher ?? fetch,
    "portfolio-risk-diagnosis",
    SYSTEM_PROMPT,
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
