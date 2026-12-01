import { macroSeriesById } from "../catalog.ts";
import { MACRO_CANONICAL_CLAIM_IDS } from "../contract.ts";
import type { MacroFrozenLedger } from "../snapshot.ts";
import type { MacroStageSpec } from "./contract.ts";
import { macroStageSpecSchema } from "./schema.ts";

export function validateMacroStageSpec(
  rawSpec: unknown,
  ledger: MacroFrozenLedger,
  allowedDomains: string[],
  reportClaimIds?: Set<string>,
): { ok: true; spec: MacroStageSpec } | { ok: false; errors: string[] } {
  const parsed = macroStageSpecSchema.safeParse(rawSpec);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map(i => `${i.path.join(".")}: ${i.message}`),
    };
  }

  const errors: string[] = [];
  const spec = parsed.data;
  if (spec.snapshotId !== ledger.snapshotId) {
    errors.push(`stageSpec.snapshotId (${spec.snapshotId}) must equal frozen snapshotId (${ledger.snapshotId})`);
  }

  const validClaims = reportClaimIds ?? new Set<string>(MACRO_CANONICAL_CLAIM_IDS);
  const validSeries = new Set(ledger.series.map(s => s.seriesId));

  for (const tab of spec.tabs) {
    for (const block of tab.blocks) {
      if (block.type === "chart") {
        for (const sid of block.seriesIds) {
          if (!macroSeriesById(sid) || !validSeries.has(sid)) {
            errors.push(`Unknown seriesId in chart block ${block.id}: ${sid}`);
          }
        }
      } else if (block.type === "claim_brief") {
        for (const cid of block.claimIds) {
          if (!validClaims.has(cid)) {
            errors.push(`Unknown claimId in claim_brief ${block.id}: ${cid}`);
          }
        }
      } else if (block.type === "web_intel_brief") {
        for (const item of block.items) {
          try {
            const host = new URL(item.url).hostname.toLowerCase();
            if (allowedDomains.length && !allowedDomains.some(d => host === d || host.endsWith(`.${d}`))) {
              errors.push(`web_intel_brief URL host not in allowedDomains: ${host}`);
            }
          } catch {
            errors.push(`Invalid URL in web_intel_brief: ${item.url}`);
          }
        }
      }
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, spec };
}

export function defaultMacroStageSpec(snapshotId: string): MacroStageSpec {
  return {
    schemaVersion: "macro-stage-spec.v1",
    snapshotId,
    tabs: [
      {
        id: "overview",
        titleZh: "宏观总览与估值锚",
        titleEn: "Overview & Anchors",
        subtitleZh: "核心定锚参数与利率曲线",
        subtitleEn: "Valuation anchors & Treasury curve",
        blocks: [
          {
            type: "valuation_anchors",
            id: "anchors_core",
            titleZh: "直接供给公司估值的宏观锚",
            titleEn: "Direct Macro Valuation Anchors",
            subtitleZh: "以下参数冻结后直接输入公司估值 DCF 折现率与永续增长约束",
            subtitleEn: "Frozen anchors powering WACC and terminal growth guardrails",
          },
          {
            type: "yield_curve",
            id: "curve_par",
            titleZh: "美债收益率曲线结构 (3M–30Y)",
            titleEn: "US Treasury Par Curve (3M–30Y)",
            noteZh: "10Y 作为名义无风险利率锚，10Y-2Y 与 10Y-3M 刻画货币政策限制性程度",
            noteEn: "10Y anchors risk-free rate while curve slopes track policy restrictiveness",
          },
          {
            type: "macro_matrix",
            id: "matrix_overview",
            titleZh: "六大宏观支柱硬数据",
            titleEn: "Six-Pillar Macro Telemetry",
          },
        ],
      },
      {
        id: "rates_credit",
        titleZh: "利率、通胀与信用",
        titleEn: "Rates & Credit",
        subtitleZh: "实际利率、盈亏平衡与信用利差",
        subtitleEn: "Real yields, breakevens & credit spreads",
        blocks: [
          {
            type: "chart",
            id: "chart_rates_real",
            titleZh: "10Y 名义美债 vs 实际利率 (TIPS)",
            titleEn: "10Y Nominal vs Real Treasury Yield",
            chartKind: "line",
            seriesIds: ["macro_us_ust_10y", "macro_us_tips_10y_real", "macro_us_breakeven_10y"],
          },
          {
            type: "chart",
            id: "chart_credit_hy",
            titleZh: "高收益利差 (HY OAS) 与隐含 ERP",
            titleEn: "HY OAS & Deterministic Implied ERP",
            chartKind: "line",
            seriesIds: ["macro_us_hy_oas", "macro_us_ig_oas"],
          },
          {
            type: "macro_matrix",
            id: "matrix_rates_credit",
            titleZh: "利率与信用明细",
            titleEn: "Rates & Credit Details",
            pillars: ["rates", "credit", "inflation"],
          },
        ],
      },
      {
        id: "growth_policy",
        titleZh: "增长、政策与情景传导",
        titleEn: "Growth & Scenarios",
        subtitleZh: "名义增长中枢、情景桥接与宏观压力冲击",
        subtitleEn: "Nominal growth ceiling, scenario bridge & stress shocks",
        blocks: [
          {
            type: "chart",
            id: "chart_growth_unemp",
            titleZh: "实际 GDP 增速与失业率",
            titleEn: "Real GDP Growth vs Unemployment",
            chartKind: "line",
            seriesIds: ["macro_us_real_gdp_qoq", "macro_us_unemployment_rate"],
          },
          {
            type: "scenario_watch",
            id: "scenarios_valuation",
            titleZh: "估值对齐的三情景宏观桥接",
            titleEn: "Valuation-Aligned Macro Scenarios",
          },
          {
            type: "transmission_map",
            id: "transmission_default",
            titleZh: "宏观到估值参数传导链",
            titleEn: "Macro-to-Valuation Transmission",
            links: [
              {
                macroDriverZh: "10Y 名义美债与实际利率",
                macroDriverEn: "10Y Treasury & Real Yield",
                transmissionChannelZh: "无风险折现基线与股权久期重定价",
                transmissionChannelEn: "Risk-free discount baseline & duration repricing",
                valuationParameterZh: "discountRateBaseline.rf & costOfEquity",
                valuationParameterEn: "discountRateBaseline.rf & costOfEquity",
                direction: "tightening",
                magnitudeNoteZh: "直接按 1:1 输入 WACC 无风险利率",
                magnitudeNoteEn: "Flows 1:1 into WACC risk-free leg",
              },
              {
                macroDriverZh: "HY / BBB 信用利差与 VIX",
                macroDriverEn: "HY / BBB OAS & VIX",
                transmissionChannelZh: "系统性风险补偿与边际债权成本",
                transmissionChannelEn: "Equity risk premium & marginal debt spread",
                valuationParameterZh: "erp & effectiveCostOfDebt",
                valuationParameterEn: "erp & effectiveCostOfDebt",
                direction: "mixed",
                magnitudeNoteZh: "共同决定隐含 ERP 与杠杆企业债务成本",
                magnitudeNoteEn: "Drives implied ERP and debt financing anchor",
              },
              {
                macroDriverZh: "CBO 潜在增长 + 5Y5Y 远期通胀",
                macroDriverEn: "Potential Real GDP + 5Y5Y Inflation",
                transmissionChannelZh: "经济名义稳态增速约束",
                transmissionChannelEn: "Long-run steady-state nominal GDP ceiling",
                valuationParameterZh: "terminalGrowth & sanityGates",
                valuationParameterEn: "terminalGrowth & sanityGates",
                direction: "easing",
                magnitudeNoteZh: "作为永续增长率默认上限与合理性护栏",
                magnitudeNoteEn: "Caps default terminal growth & sanity gates",
              },
            ],
          },
        ],
      },
    ],
  };
}
