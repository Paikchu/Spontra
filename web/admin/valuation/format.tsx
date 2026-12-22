import type {
  NormalCaseResult,
  ScenarioEntry,
  ValuationEvidence,
  ValuationModelResult,
  ValuationPublication,
  ValuationResponse,
  ValuationStageModule,
  ValuationStageModuleId,
  ValuationVersionRange,
} from "@/src/agents/company/valuation/contract";
import type { ValuationPriceGuide } from "@/src/agents/company/valuation/price-guide-contract";
import type { ValuationTriggerOutcome } from "@/src/api/admin/types/ai-runs-admin";
import {
  fmtCompactMoney as sharedFmtCompactMoney,
  fmtDurationSeconds,
  fmtMoney,
} from "../admin-utils";

export const DIMENSION_KEYS = ["businessQuality", "growthExecution", "valuationSafety", "mispricingCatalysts", "financialResilience"] as const;
export const DIMENSION_LABELS: Record<string, { label: string; weight: number }> = {
  businessQuality: { label: "生意质量", weight: 0.2 },
  growthExecution: { label: "增长兑现", weight: 0.2 },
  valuationSafety: { label: "估值安全", weight: 0.3 },
  mispricingCatalysts: { label: "错杀与催化", weight: 0.2 },
  financialResilience: { label: "财务韧性", weight: 0.1 },
};
export const VERDICT_BADGE: Record<ValuationPublication["verdict"], { label: string; tone: "up" | "down" | "warn" }> = {
  supported: { label: "支持", tone: "up" },
  not_supported: { label: "不支持", tone: "down" },
  pending: { label: "待定", tone: "warn" },
};
export const CONFIDENCE_LABELS: Record<string, string> = { high: "高", medium: "中", low: "低" };
export const FACTOR_LABELS: Record<string, string> = {
  discountRate: "折现率 (WACC)",
  wacc: "折现率 (WACC)",
  operatingMargin: "营业利润率",
  revenueGrowth: "营收增速",
  terminalGrowth: "永续增速",
  terminalRoic: "永续 ROIC",
  capex: "资本开支",
  salesToCapital: "营收资本比",
  growth: "增速",
  afterSbcEquityCashMargin: "扣 SBC 现金利润率",
  roe: "ROE",
  terminalRoe: "永续 ROE",
  multiple: "估值倍数",
  assetPrices: "资产价格",
};
export const METHOD_LABELS: Record<string, string> = {
  dcf: "DCF 现金流折现",
  ev_ebitda_forward: "远期 EV/EBITDA",
  pe_forward: "远期 P/E",
};
export const BRIDGE_STEP_LABELS: Record<string, string> = {
  revenue: "营收路径",
  margin: "营业利润率",
  reinvestment: "再投资与资本开支",
  discountRate: "折现率",
  capitalStructure: "资本结构与股本",
  multiplesAndWeights: "相对倍数与权重",
  residual: "交互项与残差",
};
export const EVENT_LABELS: Record<string, string> = {
  "filing.material.ready": "SEC 材料就绪",
  "financials.published": "财务报表更新",
  "transcript.stored": "电话会纪要入库",
  "report.published": "文件分析发布",
  "map.derived": "财报拆解更新",
  "fundamentals.updated": "基本面指标更新",
  "business.guide.published": "公司业务发布",
  "macro.published": "宏观估值锚更新",
  "feature.settings": "开关/估值输入变更",
};
export const TRIGGER_OUTCOME_META: Record<ValuationTriggerOutcome, { label: string; tone: "up" | "down" | "warn" | "neutral" }> = {
  incomplete: { label: "上次评估未完成", tone: "warn" },
  ready_to_run: { label: "待触发重估", tone: "warn" },
  up_to_date: { label: "暂无重估任务", tone: "neutral" },
  waiting_lower_layers: { label: "等待财报任务", tone: "neutral" },
  held_back_method_change: { label: "已保留原估值", tone: "neutral" },
  paused: { label: "自动调度已暂停", tone: "warn" },
  disabled: { label: "未启用自动估值", tone: "down" },
  missing_input: { label: "缺少财务基期输入", tone: "down" },
};
export const GUIDE_REASON_LABELS: Record<string, string> = {
  no_range: "当前模型缺少可用 12 个月正常经营区间。",
  no_quote: "暂未读取到有效参考收盘价。",
  unusable_quote: "当前参考收盘价不可用于估值对比。",
  stale_quote: "参考收盘价已超过时效窗口。",
  currency_mismatch: "股价货币与财报估值货币不一致。",
  incomplete_research: "研究材料尚不足以给出量化价位指引。",
  unresolved_evidence: "关键假设仍有未解决的证据缺口。",
  report_updating: "新版估值正在生成或排队，以下沿用上一期量化结果。",
  non_positive_range: "估值区间下限或基准非正数。",
};
export const FALLBACK_EXPANDED: readonly ValuationStageModuleId[] = ["thesis", "expectations_gap", "scenarios", "catalysts_risks"];
export const FALLBACK_COLLAPSED: readonly ValuationStageModuleId[] = ["triangulation", "sensitivity", "valuation_bridge", "dimensions_radar", "postmortem", "model_notes"];
export const KNOWN_MODULE_IDS = new Set<ValuationStageModuleId>([...FALLBACK_EXPANDED, ...FALLBACK_COLLAPSED]);
export const MODULE_TITLES: Record<ValuationStageModuleId, string> = {
  thesis: "核心摘要与投资论点",
  expectations_gap: "市场预期差",
  scenarios: "情景与经营路径检视",
  triangulation: "多方法交叉校验",
  sensitivity: "关键驱动敏感性",
  valuation_bridge: "估值变动归因桥",
  catalysts_risks: "催化剂 · 红队反方检视 · 证伪点",
  dimensions_radar: "五维研究评分",
  postmortem: "历史预测复盘校准",
  model_notes: "模型说明与边界提示",
};

export const muted = "text-sm text-muted-foreground";
export const numFont = "tabular-nums";

export function fmtCompactMoney(value: number | null | undefined, currency = "USD") {
  if (value == null || !Number.isFinite(value)) return "—";
  if (Math.abs(value) < 1e6) return fmtMoney(value, currency);
  return sharedFmtCompactMoney(value, currency, { minusSign: "-" });
}

export function fmtCompactCount(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value) || value <= 0) return "—";
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B 股`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M 股`;
  return `${Math.round(value).toLocaleString("zh-CN")} 股`;
}

export function fmtPct(value: number | null | undefined, digits = 1) {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(digits)}%`;
}

export function fmtSignedPct(value: number | null | undefined, digits = 1) {
  if (value == null || !Number.isFinite(value)) return "—";
  const p = value * 100;
  return `${p > 0.05 ? "+" : p < -0.05 ? "-" : ""}${Math.abs(p).toFixed(digits)}%`;
}

export function fmtSignedPerShare(delta: number | null | undefined, currency = "USD") {
  if (delta == null || !Number.isFinite(delta)) return "—";
  const prefix = delta > 0.005 ? "+" : delta < -0.005 ? "-" : "";
  return `${prefix}${fmtMoney(Math.abs(delta), currency)}`;
}

export function fmtMultiple(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "—" : `${value.toFixed(1)}x`;
}

export const fmtDuration = (seconds: number) => fmtDurationSeconds(seconds);

export function trimmed(value: string | null | undefined) {
  const s = value?.trim();
  return s ? s : null;
}

export function isEvidenceId(id: string) {
  return /^(?:[ef][0-9a-f]{4,}|[a-z]+_[a-z0-9_]+)$/i.test(id);
}

export type AnyScenarioCase = {
  key: string;
  label: string;
  perShare: number;
  entry: ScenarioEntry | NormalCaseResult;
};

export function buildInspectorCases(model: ValuationModelResult): AnyScenarioCase[] {
  const sc = model.scenarios;
  const list: AnyScenarioCase[] = [
    { key: "bear", label: "悲观", perShare: sc.bear.valuation?.perShare ?? sc.bear.result.perShare, entry: sc.bear },
  ];
  if (model.fairValueRange?.status === "available") {
    list.push({ key: "lower", label: "正常下限", perShare: model.fairValueRange.low, entry: model.fairValueRange.lower });
  }
  list.push({ key: "base", label: "基准", perShare: sc.base.valuation?.perShare ?? sc.base.result.perShare, entry: sc.base });
  if (model.fairValueRange?.status === "available") {
    list.push({ key: "upper", label: "正常上限", perShare: model.fairValueRange.high, entry: model.fairValueRange.upper });
  }
  list.push({ key: "bull", label: "乐观", perShare: sc.bull.valuation?.perShare ?? sc.bull.result.perShare, entry: sc.bull });
  if (model.managementScenario) {
    list.push({
      key: "management",
      label: "管理层",
      perShare: model.managementScenario.valuation?.perShare ?? model.managementScenario.result.perShare,
      entry: model.managementScenario,
    });
  }
  return list;
}

export function buildCitationOrder(report: ValuationPublication, model: ValuationModelResult | null, modules: ValuationStageModule[]) {
  const order = new Map<string, number>();
  const evidenceIds = new Set(report.evidence.map(e => e.evidenceId));
  const scanText = (text: string | null | undefined, trailing?: readonly string[]) => {
    if (text) {
      const re = /\[([^\]]+)\]/g;
      let match: RegExpExecArray | null;
      while ((match = re.exec(text)) !== null) {
        for (const token of match[1]!.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean)) {
          if (evidenceIds.has(token) && !order.has(token)) order.set(token, order.size + 1);
        }
      }
    }
    for (const id of trailing ?? []) {
      if (evidenceIds.has(id) && !order.has(id)) order.set(id, order.size + 1);
    }
  };

  for (const mod of modules) {
    scanText(mod.lead);
    if (mod.id === "thesis") {
      scanText(report.sections.summary);
      scanText(report.sections.thesis);
    } else if (mod.id === "expectations_gap") {
      scanText(report.sections.expectationsGap);
      if (model?.managementComparison) scanText(model.managementComparison.explanation, model.managementComparison.evidenceIds);
    } else if (mod.id === "scenarios" && model) {
      for (const item of buildInspectorCases(model)) {
        const e = item.entry;
        scanText(e.narrative, e.evidenceIds);
        if (e.assumptions) {
          for (const j of [e.assumptions.revenue, e.assumptions.margin, e.assumptions.capex]) scanText(j.rationale, j.evidenceIds);
        }
        if (e.drivers.modelType === "fcff") {
          for (const sotp of e.drivers.sotpAdjustments ?? []) scanText(sotp.rationale, sotp.evidenceIds);
          if (e.drivers.sharePath) scanText(e.drivers.sharePath.rationale, e.drivers.sharePath.evidenceIds);
          for (const seg of e.drivers.segments ?? []) scanText(seg.rationale, seg.evidenceIds);
        }
      }
    } else if (mod.id === "triangulation" && model) {
      if (model.consensus?.evidenceId) scanText(null, [model.consensus.evidenceId]);
      if (model.methodWeights) {
        for (const w of Object.values(model.methodWeights)) scanText(w.rationale, w.evidenceIds);
      }
    } else if (mod.id === "catalysts_risks") {
      for (const line of report.sections.catalysts) scanText(line);
      if (report.redTeamReview) {
        scanText(report.redTeamReview.resolutionSummary, report.redTeamReview.counterEvidenceIds);
        for (const weak of report.redTeamReview.weakestAssumptions) scanText(weak.why, weak.evidenceIds);
      }
      for (const line of report.sections.counterEvidence) scanText(line);
      for (const line of report.sections.nextChecks) scanText(line);
    } else if (mod.id === "dimensions_radar") {
      for (const d of report.dimensions) scanText(d.rationale, [...d.supportingEvidenceIds, ...d.counterEvidenceIds]);
    } else if (mod.id === "model_notes") {
      scanText(report.sections.modelNotes);
    }
  }
  return order;
}

export function CitedText({
  text,
  trailingIds,
  citationOrder,
  evidenceMap,
  onCite,
  className = "",
}: {
  text: string;
  trailingIds?: readonly string[];
  citationOrder: Map<string, number>;
  evidenceMap: Map<string, ValuationEvidence>;
  onCite: (item: ValuationEvidence) => void;
  className?: string;
}) {
  const parts: Array<{ kind: "text"; value: string } | { kind: "cite"; id: string; num: number; evidence: ValuationEvidence }> = [];
  const inlineIds = new Set<string>();
  const re = /\[([^\]]+)\]/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const rawGroup = match[1]!;
    const tokens = rawGroup.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean);
    const resolved = tokens.filter(tok => evidenceMap.has(tok) && isEvidenceId(tok));
    if (!resolved.length) continue;
    if (match.index > lastIdx) parts.push({ kind: "text", value: text.slice(lastIdx, match.index) });
    for (const id of resolved) {
      inlineIds.add(id);
      parts.push({ kind: "cite", id, num: citationOrder.get(id) ?? 0, evidence: evidenceMap.get(id)! });
    }
    lastIdx = re.lastIndex;
  }
  if (lastIdx < text.length) parts.push({ kind: "text", value: text.slice(lastIdx) });
  for (const id of trailingIds ?? []) {
    if (!inlineIds.has(id) && evidenceMap.has(id)) {
      parts.push({ kind: "cite", id, num: citationOrder.get(id) ?? 0, evidence: evidenceMap.get(id)! });
    }
  }
  return (
    <span className={className}>
      {parts.map((part, idx) =>
        part.kind === "text" ? (
          part.value
        ) : (
          <button
            key={`${part.id}-${idx}`}
            type="button"
            className="val-cite"
            title={part.evidence.title}
            onClick={() => onCite(part.evidence)}
          >
            [{part.num > 0 ? part.num : part.id.slice(0, 4)}]
          </button>
        ),
      )}
    </span>
  );
}

export function SectionHeading({ title }: { title: string; emphasis?: ValuationStageModule["emphasis"] }) {
  return (
    <div className="val-section-head">
      <h2 className="text-base font-semibold tracking-tight text-foreground">{title}</h2>
    </div>
  );
}

export function buildTimeline<T extends { time: string }>(
  bars: T[],
  versions: ValuationResponse["versions"],
  report: ValuationPublication,
  current: ValuationVersionRange | null,
): Array<T & { low: number | null; base: number | null; high: number | null }> {
  const sorted = [...bars].sort((a, b) => a.time.localeCompare(b.time));
  const last = sorted.at(-1)?.time ?? "";
  if (!last || !current) return sorted.map(bar => ({ ...bar, low: null, base: null, high: null }));
  const checkpoints = new Map<string, ValuationVersionRange & { timestamp: string }>();
  function insert(date: string, timestamp: string, range: ValuationVersionRange) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || ![range.low, range.base, range.high].every(Number.isFinite)) return;
    const effective = date > last ? last : date;
    if ((checkpoints.get(effective)?.timestamp ?? "") > timestamp) return;
    checkpoints.set(effective, { low: range.low, base: range.base, high: range.high, timestamp });
  }
  for (const v of versions) {
    if (v.reportStatus !== "ready" || !v.normalRange || v.generatedAt > report.generatedAt) continue;
    insert((v.researchAsOf || v.generatedAt).slice(0, 10), v.generatedAt, v.normalRange);
  }
  const active = versions.find(v => v.versionId === report.versionId);
  insert((active?.researchAsOf || report.researchAsOf || report.generatedAt).slice(0, 10), report.generatedAt, current);
  const ordered = [...checkpoints].sort(([a], [b]) => a.localeCompare(b));
  let i = -1;
  return sorted.map(bar => {
    while (i + 1 < ordered.length && ordered[i + 1]![0] <= bar.time) i++;
    const matched = ordered[i]?.[1];
    return { ...bar, low: matched?.low ?? null, base: matched?.base ?? null, high: matched?.high ?? null };
  });
}

export function resolvedGuideOf(val: ValuationResponse | undefined, report: ValuationPublication): ValuationPriceGuide {
  if (val?.priceGuide && val.priceGuide.reportVersionId === report.versionId) return val.priceGuide;
  const reason = report.model?.fairValueRange?.status === "available" ? "no_quote" : "no_range";
  return { status: "unavailable", reportVersionId: report.versionId, quote: null, reason };
}

export function resolvedModelOf(val: ValuationResponse | undefined, report: ValuationPublication): ValuationModelResult | null {
  if (report.reportStatus !== "ready") return null;
  if (val?.researchStatus && val.researchStatus !== "valid" && val.researchStatus !== "review_required") return null;
  const refreshing = Boolean(
    val?.outdated ||
    val?.researchStatus === "review_required" ||
    val?.priceImpact?.freshnessStatus === "updating" ||
    val?.priceImpact?.freshnessStatus === "review_required",
  );
  if (val?.priceImpact?.quantificationStatus === "unavailable" && !refreshing) return null;
  return report.model;
}
