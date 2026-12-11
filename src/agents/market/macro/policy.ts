import { z } from "zod";
import { requireDb } from "../../../core.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { emit } from "../../../pipeline/outbox.ts";
import { defineTool } from "../../../ai/tools/registry.ts";
import type { MarketResearchStrategy, PublicResearchLoopState } from "../shared/engine.ts";
import type { PublicResearchDraft } from "../shared/contract.ts";
import { MACRO_CANONICAL_CLAIM_IDS } from "./contract.ts";
import { computeMacroMaterialityDiff } from "./compute.ts";
import { buildAndFreezeMacroLedger, readFrozenMacroLedger, type MacroFrozenLedger, type MacroSnapshotEnv } from "./snapshot.ts";
import { compileMacroStage } from "./stage/compile.ts";
import type { MacroStageSpec } from "./stage/contract.ts";
import { defaultMacroStageSpec, validateMacroStageSpec } from "./stage/policy.ts";
import {
  bindMacroSnapshotStageArtifact,
  readLatestMacroSnapshotRecord,
  readMacroHarnessConfig,
} from "./store.ts";

type LoopTool = ReturnType<NonNullable<MarketResearchStrategy["extraTools"]>>[number];

function snapEnvOf(env: AnalysisEnv): MacroSnapshotEnv {
  return { DB: requireDb(env), SEC_FILINGS: env.SEC_FILINGS };
}

function snapshotIdFromRun(run: { frozenExtra?: Record<string, unknown> }): string | undefined {
  return typeof run.frozenExtra?.snapshotId === "string" ? run.frozenExtra.snapshotId : undefined;
}

export async function readMacroFrozenLedgerForDraft(
  env: AnalysisEnv,
  draft?: PublicResearchDraft | null,
): Promise<MacroFrozenLedger | null> {
  const rawSpec = (draft as { stageSpec?: { snapshotId?: unknown } } | null | undefined)?.stageSpec;
  const sid = typeof rawSpec?.snapshotId === "string" ? rawSpec.snapshotId : undefined;
  return readFrozenMacroLedger(snapEnvOf(env), sid);
}

export const MACRO_RESEARCH_STRATEGY: MarketResearchStrategy = {
  type: "macro",
  autoPublishOnApproval: true,
  webBudget: () => ({ searches: 12, webReads: 6 }),
  domainDirective: [
    "你是 Spontra 的首席买方宏观策略、美元流动性与估值锚定分析师（market.macro）。",
    "分析必须严格基于冻结后的 8 支柱硬数据账本（增长、通胀、利率曲线、信用利差、汇率大宗、货币财政、美元流动性管道、机构杠杆与资金流），严禁编造未经工具返回的数值。",
    `核心声明必须优先覆盖并复用规范 ID：${MACRO_CANONICAL_CLAIM_IDS.join(", ")}。`,
    "在给出宏观判断的同时，必须阐明对公司估值（company.valuation）与资产风险偏好的关键传导路径：",
    "1) 无风险利率锚（10Y 美债）、实际利率（TIPS）与期限结构对 WACC 折现率的边际影响；",
    "2) 隐含股权风险溢价（ERP）与 IG/BBB/HY 信用利差对股权与债权融资成本的传导；",
    "3) 潜在实际 GDP + 5Y5Y 远期通胀预期构成的长期名义增速上限对永续增长率（terminalGrowth）的约束；",
    "4) 美元净流动性（WALCL − TGA − ON RRP）、SOFR − IORB 融资利差、OFR 担保回购与 Form PF 对冲基金杠杆、CFTC 杠杆基金头寸、VIX 期限结构/CTA/Vol-Control 阈值、USD/JPY 套息风险及离岸稳定币净铸造对风险溢价与流动性边际的影响；",
    "5) 估值对齐的 Upside / Base / Downside 三情景宏观参数桥接（rfDeltaBps / erpDeltaBps / growthDeltaBps）。",
    "撰写草稿前先调用 read_macro_ledger 与 read_macro_valuation_pack，并在保存 stageSpec 前调用 preview_compiled_macro_stage 校验区块结构。",
  ].join("\n"),
  reviewerNote: [
    "独立反证审查重点校验：",
    "1) 声明数值是否与冻结宏观账本（macro_snapshots）及 MacroValuationPack 完全一致；",
    "2) 是否包含可量化证伪条件（invalidationCondition）且未回避不利宏观及流动性反证（如高实际利率、通胀粘性、信用利差走阔、净流动性收缩、融资利差飙升或系统化去杠杆风险）；",
    "3) 对估值折现率、ERP、流动性溢价与永续增长上限的传导推导是否逻辑严密，stageSpec 是否通过校验。",
  ].join("\n"),
  enrichmentDirective:
    "补充最新美联储沟通纪要、财政部 TGA 发债与现金余额节奏、OFR 货币市场/对冲基金融资数据、Primary Dealer/Prime Book/BofA FMS/FINRA/NAAIM/TIC 持仓流向及通胀分解等公开一手来源，对比当前硬数据账本校验是否存在二阶拐点。",
  branchDirectives: [
    "Track 1 — 宏观硬数据与流动性管道：增长、通胀粘性、长期名义增长上限，以及美联储资产负债表（WALCL − TGA − ON RRP）、准备金、SOFR − IORB、货币基金与稳定币离岸流动性等硬数据账本分析。",
    "Track 2 — 利率曲线、信用利差、机构杠杆与跨境资金流：TIPS 实际利率、HY/IG OAS、隐含 ERP，以及 OFR 回购与 Form PF 杠杆、CFTC 期货仓位、VIX 期限结构/CTA/Vol-Control、Prime Book、BofA FMS、FINRA 融资余额、NAAIM、USD/JPY 套息与 TIC 跨境持仓，主动寻找与表面风险偏好相反的反证。",
  ],
  async freezeExtra(env, input) {
    const sEnv = snapEnvOf(env);
    const extraSnap = (input as { snapshotId?: unknown }).snapshotId;
    const sid = typeof extraSnap === "string" ? extraSnap : undefined;
    const ledger = (await readFrozenMacroLedger(sEnv, sid))
      ?? (await buildAndFreezeMacroLedger(sEnv));
    return {
      snapshotId: ledger.snapshotId,
      ledgerHash: ledger.ledgerHash,
      materialAnchorHash: ledger.materialAnchorHash,
      asOf: ledger.asOf,
      summary: ledger.summary,
      valuationPack: ledger.valuationPack,
      materialityDiff: ledger.materialityDiff,
    };
  },
  extraTools({ env, run }) {
    const t = defineTool<PublicResearchLoopState>();

    const readMacroLedgerTool = t({
      name: "read_macro_ledger",
      description: "Read the frozen 8-pillar macro, liquidity & positioning telemetry ledger (series latest values, deltas, 3Y z-scores, macro & liquidity regimes, anomalies).",
      parameters: z.object({
        pillar: z.enum(["all", "growth", "inflation", "rates", "credit", "fx_commodities", "policy", "liquidity", "positioning"]).optional(),
      }),
      concurrencySafe: true,
      async execute(args, ctx) {
        const sEnv = snapEnvOf(env);
        const ledger = await ctx.stage("macro:read_ledger", async () =>
          (await readFrozenMacroLedger(sEnv, snapshotIdFromRun(run)))
          ?? (await buildAndFreezeMacroLedger(sEnv)),
        );
        const filter = args.pillar && args.pillar !== "all" ? args.pillar : null;
        return {
          snapshotId: ledger.snapshotId,
          asOf: ledger.asOf,
          regime: ledger.summary.regime,
          regimeConfidence: ledger.summary.regimeConfidence,
          liquidityRegime: ledger.summary.liquidityRegime ?? "unavailable",
          liquiditySummary: ledger.summary.liquiditySummary ?? null,
          pillarScores: ledger.summary.pillarScores,
          anomalies: ledger.summary.anomalies,
          series: ledger.series
            .filter(s => !filter || s.pillar === filter)
            .map(s => ({
              seriesId: s.seriesId,
              pillar: s.pillar,
              titleEn: s.titleEn,
              titleZh: s.titleZh,
              unit: s.unit,
              latestDate: s.latestDate,
              latestValue: s.latestValue,
              deltaAbs: s.deltaAbs,
              zScore3y: s.zScore3y,
              pctRank3y: s.pctRank3y,
            })),
        };
      },
      observe(_args, val) {
        return `Macro ledger ${val.snapshotId} (${val.asOf}, regime=${val.regime}, series=${val.series.length}, anomalies=${val.anomalies.length}):\n${JSON.stringify(val, null, 2)}`;
      },
    });

    const readValuationPackTool = t({
      name: "read_macro_valuation_pack",
      description: "Read the MacroValuationPack anchored to the frozen ledger (discountAnchors, yieldCurve, growthAnchors, scenarioBridge, stressShocks).",
      parameters: z.object({}),
      concurrencySafe: true,
      async execute(_args, ctx) {
        const sEnv = snapEnvOf(env);
        const ledger = await ctx.stage("macro:read_valuation_pack", async () =>
          (await readFrozenMacroLedger(sEnv, snapshotIdFromRun(run)))
          ?? (await buildAndFreezeMacroLedger(sEnv)),
        );
        return ledger.valuationPack;
      },
      observe(_args, pack) {
        return `MacroValuationPack ${pack.snapshotId} (hash=${pack.materialAnchorHash}):\n${JSON.stringify(pack, null, 2)}`;
      },
    });

    const previewStageTool = t({
      name: "preview_compiled_macro_stage",
      description: "Validate and compile a macro stageSpec JSON against the frozen macro ledger before submitting the draft.",
      parameters: z.object({
        stageSpec: z.record(z.string(), z.unknown()),
      }),
      concurrencySafe: true,
      async execute(args) {
        const sEnv = snapEnvOf(env);
        const [ledger, harness] = await Promise.all([
          readFrozenMacroLedger(sEnv, snapshotIdFromRun(run)),
          readMacroHarnessConfig(sEnv.DB),
        ]);
        const resolved = ledger ?? (await buildAndFreezeMacroLedger(sEnv));
        const validation = validateMacroStageSpec(
          args.stageSpec,
          resolved,
          harness.webResearch.allowedDomains,
        );
        if (!validation.ok) {
          return { ok: false as const, errors: validation.errors };
        }
        const compiled = compileMacroStage({
          lang: "zh",
          mode: "compiled_report",
          ledger: resolved,
          spec: validation.spec,
        });
        return {
          ok: true as const,
          snapshotId: resolved.snapshotId,
          tabCount: compiled.tabs.length,
          blockCount: compiled.tabs.reduce((acc, tab) => acc + tab.blocks.length, 0),
        };
      },
      observe(_args, result) {
        return result.ok
          ? `stageSpec validated cleanly (${result.tabCount} tabs, ${result.blockCount} blocks for ${result.snapshotId}).`
          : `stageSpec validation FAILED:\n- ${result.errors.join("\n- ")}`;
      },
    });

    return [readMacroLedgerTool, readValuationPackTool, previewStageTool] as LoopTool[];
  },
  validateDraft(draft) {
    if (!draft.claims.length) {
      throw new Error("Macro draft must include at least one claim");
    }
    const ids = new Set(draft.claims.map(c => c.id));
    if (!ids.has("macro_valuation_discount_anchor") && !ids.has("macro_rates_curve")) {
      throw new Error("Macro draft must include macro_valuation_discount_anchor or macro_rates_curve claim");
    }
  },
  async onBeforeAutoPublish(env, draft, version) {
    const sEnv = snapEnvOf(env);
    const [ledger, harness] = await Promise.all([
      readMacroFrozenLedgerForDraft(env, draft),
      readMacroHarnessConfig(sEnv.DB),
    ]);
    const resolvedLedger = ledger ?? (await buildAndFreezeMacroLedger(sEnv));
    const claimIds = new Set(draft.claims.map(c => c.id));
    const candidateSpec = (draft as { stageSpec?: unknown }).stageSpec;
    let chosenSpec: MacroStageSpec = defaultMacroStageSpec(resolvedLedger.snapshotId);
    if (candidateSpec) {
      const checked = validateMacroStageSpec(
        candidateSpec,
        resolvedLedger,
        harness.webResearch.allowedDomains,
        claimIds,
      );
      if (!checked.ok) {
        throw new Error(`Invalid macro stageSpec: ${checked.errors.join("; ")}`);
      }
      chosenSpec = checked.spec;
    }

    const r2Key = `macro/stages/${draft.reportId}/${version}.json`;
    await sEnv.SEC_FILINGS.put(r2Key, JSON.stringify({
      snapshotId: resolvedLedger.snapshotId,
      reportId: draft.reportId,
      version,
      stageSpec: chosenSpec,
      valuationPack: resolvedLedger.valuationPack,
    }), {
      httpMetadata: { contentType: "application/json; charset=utf-8" },
    });
    await bindMacroSnapshotStageArtifact(sEnv.DB, resolvedLedger.snapshotId, draft.reportId, version, r2Key);
  },
  async beforePublishPolicy(env, draft) {
    const db = requireDb(env);
    const [harness, latestSnapshot, prevRow] = await Promise.all([
      readMacroHarnessConfig(db),
      readLatestMacroSnapshotRecord(db),
      db.prepare(
        `SELECT snapshot_id, valuation_pack_json FROM macro_snapshots
         WHERE stage_report_id IS NOT NULL
         ORDER BY created_at DESC LIMIT 1`,
      ).first<{ snapshot_id: string; valuation_pack_json: string }>(),
    ]);

    if (!harness.materialityGate.enabled || !latestSnapshot || !prevRow || prevRow.snapshot_id === latestSnapshot.snapshotId) {
      return { skipDownstreamInvalidation: false };
    }

    try {
      const prevPack = JSON.parse(prevRow.valuation_pack_json);
      const diff = computeMacroMaterialityDiff(prevPack, latestSnapshot.valuationPack, harness.materialityGate);
      if (!diff.isMaterial) {
        console.log(JSON.stringify({
          event: "macro-publish-conservative-gate",
          reportId: draft.reportId,
          skipDownstreamInvalidation: true,
          snapshotId: latestSnapshot.snapshotId,
          previousPublishedSnapshotId: prevRow.snapshot_id,
        }));
        return {
          skipDownstreamInvalidation: true,
          invalidateClaimIds: [],
        };
      }
      return {
        skipDownstreamInvalidation: false,
        invalidateClaimIds: diff.invalidateClaimIds,
      };
    } catch {
      return { skipDownstreamInvalidation: false };
    }
  },
  async onAfterAutoPublish(env, publishedVersion, _draft, context) {
    if (context?.skipDownstreamInvalidation || !context?.affectedTickers.length) return;
    await emit(env, context.affectedTickers.map(ticker => ({
      type: "macro.published",
      ticker,
      task: "valuation" as const,
      causeId: publishedVersion.version,
    })));
  },
};
