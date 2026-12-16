import type { WorkspaceFile } from "../../../ai/computer/contract.ts";
import { requireDb } from "../../../core.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { emit } from "../../../pipeline/outbox.ts";
import type { MarketResearchStrategy } from "../shared/engine.ts";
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
  webBudget: (run) => {
    const raw = (run.frozenExtra as { webBudget?: { searches?: unknown; webReads?: unknown } } | undefined)?.webBudget;
    return {
      searches: typeof raw?.searches === "number" && raw.searches >= 0 ? raw.searches : 12,
      webReads: typeof raw?.webReads === "number" && raw.webReads >= 0 ? raw.webReads : 6,
    };
  },
  domainDirective: [
    "你是 Spontra 的首席买方宏观策略、美元流动性与估值锚定分析师（market.macro）。",
    "分析必须严格基于冻结后的 8 支柱硬数据账本（增长、通胀、利率曲线、信用利差、汇率大宗、货币财政、美元流动性管道、机构杠杆与资金流），严禁编造未经工具返回的数值。",
    `核心声明必须优先覆盖并复用规范 ID：${MACRO_CANONICAL_CLAIM_IDS.join(", ")}。`,
    "在给出宏观判断的同时，必须阐明对公司估值（company.valuation）与投资组合仓位（user.portfolio_risk）的关键传导路径：",
    "1) 国债收益率曲线结构与倒挂监测（10Y-2Y、10Y-3M、30Y-2Y、2Y-3M、倒挂深度、持续交易日、熊平/牛陡动态及倒挂解除信号）：若曲线处于倒挂或刚解除倒挂，必须单列 macro_yield_curve_signal 声明，清晰拆解「倒挂说明了什么」「对仓位/杠杆/行业暴露的影响」「对公司估值 WACC/ERP/盈利周期的影响」；",
    "2) 无风险利率锚（10Y 美债）、实际利率（TIPS）与期限结构对 WACC 折现率的边际影响；",
    "3) 隐含股权风险溢价（ERP）与 IG/BBB/HY 信用利差对股权与债权融资成本的传导；",
    "4) 潜在实际 GDP + 5Y5Y 远期通胀预期构成的长期名义增速上限对永续增长率（terminalGrowth）的约束，以及萨姆规则/失业率拐点对盈利周期的影响；",
    "5) 美元净流动性（WALCL − TGA − ON RRP）、SOFR − IORB 融资利差、OFR 担保回购与 Form PF 对冲基金杠杆、CFTC 杠杆基金头寸、VIX 期限结构/CTA/Vol-Control 阈值、USD/JPY 套息风险及离岸稳定币净铸造对风险溢价与流动性边际的影响；",
    "6) 估值对齐的 Upside / Base / Downside 三情景宏观参数桥接（rfDeltaBps / erpDeltaBps / growthDeltaBps）与宏观压力测试。",
    "撰写草稿前先阅读 /workspace/in/macro-ledger.json、/workspace/in/macro-valuation-pack.json 与 /workspace/in/macro-signals.json（包含多宏观信号监控引擎与国债曲线倒挂诊断），建议在 stageSpec 的 overview 页顶部包含 macro_signals 区块，并在保存 stageSpec 前调用 codemode:spontra.previewStage(stageSpec) 校验区块结构。",
  ].join("\n"),
  reviewerNote: [
    "独立反证审查重点校验：",
    "1) 声明数值是否与冻结宏观账本（macro_snapshots）、MacroValuationPack 及 /workspace/in/macro-signals.json 完全一致；",
    "2) 是否充分响应所有 active 级别以上的宏观监测信号（特别是国债收益率倒挂/解倒挂、信用利差走阔、实际利率高压、净流动性收缩、萨姆规则升温），并给出可量化证伪条件（invalidationCondition）；",
    "3) 对仓位配置、估值折现率、ERP、流动性溢价与永续增长上限的传导推导是否逻辑严密，stageSpec 是否通过校验。",
  ].join("\n"),
  branchDirectives: [
    "Track 1 — 宏观硬数据、收益率曲线与流动性管道：美债曲线倒挂/平坦化/牛陡动态（10Y-2Y、10Y-3M、30Y-2Y）、增长与萨姆规则拐点、通胀粘性、长期名义增长上限，以及美联储资产负债表（WALCL − TGA − ON RRP）、准备金、SOFR − IORB、货币基金与稳定币离岸流动性等硬数据账本分析。",
    "Track 2 — 信用利差、估值传导、机构杠杆与跨境资金流：TIPS 实际利率、HY/IG OAS、隐含 ERP 与收益率倒挂对公司 WACC/盈利/估值的传导，以及 OFR 回购与 Form PF 杠杆、CFTC 期货仓位、VIX 期限结构/CTA/Vol-Control、Prime Book、BofA FMS、FINRA 融资余额、NAAIM、USD/JPY 套息与 TIC 跨境持仓，主动寻找与表面风险偏好相反的反证。",
  ],
  async freezeExtra(env, input) {
    const sEnv = snapEnvOf(env);
    const extraSnap = (input as { snapshotId?: unknown }).snapshotId;
    const sid = typeof extraSnap === "string" ? extraSnap : undefined;
    const [ledgerResult, harness] = await Promise.all([
      readFrozenMacroLedger(sEnv, sid),
      readMacroHarnessConfig(sEnv.DB),
    ]);
    const ledger = ledgerResult ?? (await buildAndFreezeMacroLedger(sEnv));
    return {
      snapshotId: ledger.snapshotId,
      ledgerHash: ledger.ledgerHash,
      materialAnchorHash: ledger.materialAnchorHash,
      asOf: ledger.asOf,
      summary: ledger.summary,
      valuationPack: ledger.valuationPack,
      materialityDiff: ledger.materialityDiff,
      webBudget: {
        searches: harness.webResearch.maxSearches,
        webReads: harness.webResearch.maxWebReads,
      },
    };
  },
  async workspaceFiles({ env, run }) {
    const sEnv = snapEnvOf(env);
    const ledger = (await readFrozenMacroLedger(sEnv, snapshotIdFromRun(run)))
      ?? (await buildAndFreezeMacroLedger(sEnv));
    return [
      { path: "/workspace/in/macro-ledger.json", content: JSON.stringify(ledger, null, 2), readOnly: true },
      { path: "/workspace/in/macro-valuation-pack.json", content: JSON.stringify(ledger.valuationPack, null, 2), readOnly: true },
      {
        path: "/workspace/in/macro-signals.json",
        content: JSON.stringify({
          snapshotId: ledger.snapshotId,
          asOf: ledger.asOf,
          regime: ledger.summary.regime,
          yieldCurveAnalysis: ledger.summary.yieldCurveAnalysis ?? null,
          signals: ledger.summary.signals ?? [],
          anomalies: ledger.summary.anomalies,
        }, null, 2),
        readOnly: true,
      },
    ] satisfies WorkspaceFile[];
  },
  async validateStageSpec({ env, run, stageSpec, claimIds }) {
    const sEnv = snapEnvOf(env);
    const [ledger, harness] = await Promise.all([
      readFrozenMacroLedger(sEnv, snapshotIdFromRun(run)),
      readMacroHarnessConfig(sEnv.DB),
    ]);
    const resolved = ledger ?? (await buildAndFreezeMacroLedger(sEnv));
    const validation = validateMacroStageSpec(stageSpec, resolved, harness.webResearch.allowedDomains, claimIds);
    if (!validation.ok) return { ok: false, errors: validation.errors };
    const compiled = compileMacroStage({
      lang: "zh",
      mode: "compiled_report",
      ledger: resolved,
      spec: validation.spec,
    });
    return {
      ok: true,
      summary: {
        snapshotId: resolved.snapshotId,
        tabCount: compiled.tabs.length,
        blockCount: compiled.tabs.reduce((acc, tab) => acc + tab.blocks.length, 0),
      },
    };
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
  },
  async beforePublishPolicy(env, draft) {
    const db = requireDb(env);
    const [harness, frozenLedger, prevRow] = await Promise.all([
      readMacroHarnessConfig(db),
      readMacroFrozenLedgerForDraft(env, draft),
      db.prepare(
        `SELECT snapshot_id, valuation_pack_json FROM macro_snapshots
         WHERE stage_report_id IS NOT NULL
         ORDER BY created_at DESC LIMIT 1`,
      ).first<{ snapshot_id: string; valuation_pack_json: string }>(),
    ]);
    const targetSnapshot = frozenLedger ?? (await readLatestMacroSnapshotRecord(db));

    if (!harness.materialityGate.enabled || !targetSnapshot || !prevRow || prevRow.snapshot_id === targetSnapshot.snapshotId) {
      return { skipDownstreamInvalidation: false };
    }

    try {
      const prevPack = JSON.parse(prevRow.valuation_pack_json);
      const diff = computeMacroMaterialityDiff(prevPack, targetSnapshot.valuationPack, harness.materialityGate);
      if (!diff.isMaterial) {
        console.log(JSON.stringify({
          event: "macro-publish-conservative-gate",
          reportId: draft.reportId,
          skipDownstreamInvalidation: true,
          snapshotId: targetSnapshot.snapshotId,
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
  async onAfterAutoPublish(env, publishedVersion, draft, context) {
    const sEnv = snapEnvOf(env);
    const rawSpec = (draft as { stageSpec?: { snapshotId?: unknown } } | null | undefined)?.stageSpec;
    const sid = typeof rawSpec?.snapshotId === "string"
      ? rawSpec.snapshotId
      : (await readMacroFrozenLedgerForDraft(env, draft))?.snapshotId;
    if (sid) {
      const r2Key = `macro/stages/${draft.reportId}/${publishedVersion.version}.json`;
      await bindMacroSnapshotStageArtifact(sEnv.DB, sid, draft.reportId, publishedVersion.version, r2Key).catch((err) => {
        console.error(JSON.stringify({ event: "macro-bind-snapshot-failed", snapshotId: sid, error: String(err) }));
      });
    }
    if (context?.skipDownstreamInvalidation || !context?.affectedTickers.length) return;
    await emit(env, context.affectedTickers.map(ticker => ({
      type: "macro.published",
      ticker,
      task: "valuation" as const,
      causeId: publishedVersion.version,
    })));
  },
};
