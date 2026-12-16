import { macroSeriesById } from "../catalog.ts";
import { MACRO_CANONICAL_CLAIM_IDS } from "../contract.ts";
import type { MacroFrozenLedger } from "../snapshot.ts";
import type { MacroStageSpec } from "./contract.ts";
import { macroStageSpecSchema } from "./schema.ts";

export function validateMacroStageSpec(
  rawSpec: unknown,
  ledger: MacroFrozenLedger,
  allowedDomains: string[],
  reportClaimIds?: ReadonlySet<string>,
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

  const validClaims: ReadonlySet<string> = reportClaimIds ?? new Set<string>(MACRO_CANONICAL_CLAIM_IDS);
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
            type: "macro_signals",
            id: "signals_radar",
            titleZh: "多宏观风险雷达与异动监测",
            titleEn: "Multi-Macro Signal & Risk Radar",
            subtitleZh: "自动监测美债收益率倒挂、信用利差、实际利率、美元流动性、通胀与就业拐点，并拆解对仓位与公司估值的影响",
            subtitleEn: "Live monitors across yield curve inversion, credit spreads, real rates, USD liquidity, inflation & labor inflection",
          },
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
            noteZh: "10Y 作为名义无风险利率锚，10Y-2Y、10Y-3M 与 30Y-2Y 实时刻画曲线倒挂与货币政策限制性程度",
            noteEn: "10Y anchors risk-free rate while 10Y-2Y, 10Y-3M & 30Y-2Y track inversion and policy restrictiveness",
          },
          {
            type: "macro_matrix",
            id: "matrix_overview",
            titleZh: "八大宏观与流动性支柱硬数据",
            titleEn: "Eight-Pillar Macro & Liquidity Telemetry",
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
            id: "chart_curve_slopes",
            titleZh: "美债期限利差与倒挂轨迹 (10Y-2Y / 10Y-3M / 30Y-2Y, bps)",
            titleEn: "Treasury Curve Spreads & Inversion History (bps)",
            chartKind: "line",
            seriesIds: ["macro_us_curve_10y_2y", "macro_us_curve_10y_3m", "macro_us_curve_30y_2y"],
          },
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
        id: "liquidity_flows",
        titleZh: "流动性与资金流",
        titleEn: "Liquidity & Flows",
        subtitleZh: "美联储净流动性、融资利差、OFR 杠杆与 CFTC 持仓",
        subtitleEn: "Fed net liquidity, funding spreads, OFR repo & CFTC positioning",
        blocks: [
          {
            type: "chart",
            id: "chart_net_liquidity",
            titleZh: "美联储净流动性与准备金余额 (USD Bn)",
            titleEn: "Fed Net Liquidity vs Bank Reserves (USD Bn)",
            chartKind: "line",
            seriesIds: ["macro_liq_net_liquidity", "macro_liq_bank_reserves"],
          },
          {
            type: "chart",
            id: "chart_tga_rrp",
            titleZh: "财政部 TGA 与逆回购回笼结构 (USD Bn)",
            titleEn: "TGA, ON RRP & Combined Drain (USD Bn)",
            chartKind: "line",
            seriesIds: ["macro_liq_tga_balance", "macro_liq_on_rrp", "macro_liq_tga_rrp_drain"],
          },
          {
            type: "chart",
            id: "chart_sofr_iorb",
            titleZh: "SOFR − IORB 隔夜融资利差 (bps)",
            titleEn: "SOFR - IORB Overnight Funding Spread (bps)",
            chartKind: "bar",
            seriesIds: ["macro_liq_sofr_iorb_spread"],
          },
          {
            type: "chart",
            id: "chart_ofr_repo",
            titleZh: "OFR FICC 担保回购与一级交易商美债融资 (USD Bn)",
            titleEn: "OFR FICC Sponsored Repo & Primary Dealer Financing",
            chartKind: "line",
            seriesIds: ["macro_pos_ofr_sponsored_repo", "macro_pos_ofr_pd_repo"],
          },
          {
            type: "chart",
            id: "chart_cftc_lev",
            titleZh: "CFTC 杠杆基金标普与美债期货净头寸 (Contracts)",
            titleEn: "CFTC Leveraged Funds Net ES & 10Y Futures",
            chartKind: "line",
            seriesIds: ["macro_pos_cftc_es_net", "macro_pos_cftc_10y_net"],
          },
          {
            type: "macro_matrix",
            id: "matrix_liquidity_flows",
            titleZh: "流动性管道与杠杆资金流明细",
            titleEn: "Liquidity Plumbing & Positioning Details",
            pillars: ["liquidity", "positioning"],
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
                macroDriverZh: "国债收益率曲线倒挂 (10Y-2Y / 10Y-3M < 0)",
                macroDriverEn: "Yield Curve Inversion (10Y-2Y / 10Y-3M < 0)",
                transmissionChannelZh: "银行净息差压缩与信贷标准收紧，滞后 6–18 个月传导至盈利周期并抬升风险溢价",
                transmissionChannelEn: "Bank NIM compression & tighter lending standards raise ERP and weigh on cyclical earnings",
                valuationParameterZh: "erp / costOfDebt / cyclicalMargin & portfolioBeta",
                valuationParameterEn: "erp / costOfDebt / cyclicalMargin & portfolioBeta",
                direction: "tightening",
                magnitudeNoteZh: "触发 ERP 晚周期上调与倒挂衰退压力情景，需下调组合高贝塔杠杆并审视再融资墙",
                magnitudeNoteEn: "Adds late-cycle ERP buffer & inversion recession shock; trims high-beta leverage",
              },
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
              {
                macroDriverZh: "美元净流动性与 SOFR-IORB 融资利差",
                macroDriverEn: "USD Net Liquidity & SOFR-IORB Spread",
                transmissionChannelZh: "机构杠杆融资可得性与风险资产流动性溢价",
                transmissionChannelEn: "Dealer balance-sheet capacity & risk-asset liquidity premium",
                valuationParameterZh: "erp & multipleGuardrail",
                valuationParameterEn: "erp & multipleGuardrail",
                direction: "mixed",
                magnitudeNoteZh: "净流动性收缩或融资利差飙升时压制估值扩张弹性",
                magnitudeNoteEn: "Liquidity drain or funding stress caps multiple expansion",
              },
            ],
          },
        ],
      },
    ],
  };
}
