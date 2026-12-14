import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Bar, BarChart, CartesianGrid, Cell, Line, LineChart, PolarAngleAxis, PolarGrid, PolarRadiusAxis,
  Radar, RadarChart, ReferenceLine, XAxis, YAxis,
} from "recharts";
import { Button } from "@/web/shared/ui/button";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/web/shared/ui/chart";
import { Dialog, DialogContent, DialogTitle } from "@/web/shared/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import type { LiveMarketDaily } from "@/src/foundation/financials/market-daily-contract";
import type {
  NormalCaseResult,
  ScenarioEntry,
  ValuationEvidence,
  ValuationModelResult,
  ValuationPublication,
  ValuationResponse,
  ValuationStageLayout,
  ValuationStageModule,
  ValuationStageModuleId,
  ValuationVersionRange,
  ValuationVersionSummary,
} from "@/src/agents/company/valuation/contract";
import type { ValuationPriceGuide } from "@/src/agents/company/valuation/price-guide-contract";
import type { MacroStageResponse } from "@/src/agents/market/macro/stage/contract";
import type { AiCompanyDetail, ValuationTriggerOutcome, ValuationTriggerStatus } from "@/src/api/admin/types/ai-runs-admin";
import { adminApi, AdminApiError } from "./admin-api";
import { AdminDisclosure } from "./admin-disclosure";
import { AdminPageLoading } from "./admin-loading";
import { ArticleTracePanel } from "./article-trace";
import { usePublicFeedCache } from "./public-feed-cache";
import {
  BenchmarkPlaceholder,
  ReportSplitWorkspace,
  formatSourceHost,
  parseInspectorPanel,
  type SplitInspectorPanel,
  type SplitWorkspaceSourceItem,
} from "./report-split-workspace";
import "./valuation-stage.css";

const LOCALE_QUERY = "lang=zh-CN&schema=artifact-i18n-v3-merged";
const DIMENSION_KEYS = ["businessQuality", "growthExecution", "valuationSafety", "mispricingCatalysts", "financialResilience"] as const;
const DIMENSION_LABELS: Record<string, { label: string; weight: number }> = {
  businessQuality: { label: "生意质量", weight: 0.2 },
  growthExecution: { label: "增长兑现", weight: 0.2 },
  valuationSafety: { label: "估值安全", weight: 0.3 },
  mispricingCatalysts: { label: "错杀与催化", weight: 0.2 },
  financialResilience: { label: "财务韧性", weight: 0.1 },
};
const VERDICT_BADGE: Record<ValuationPublication["verdict"], { label: string; tone: "up" | "down" | "warn" }> = {
  supported: { label: "支持", tone: "up" },
  not_supported: { label: "不支持", tone: "down" },
  pending: { label: "待定", tone: "warn" },
};
const CONFIDENCE_LABELS: Record<string, string> = { high: "高", medium: "中", low: "低" };
const FACTOR_LABELS: Record<string, string> = {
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
const METHOD_LABELS: Record<string, string> = {
  dcf: "DCF 现金流折现",
  ev_ebitda_forward: "远期 EV/EBITDA",
  pe_forward: "远期 P/E",
};
const BRIDGE_STEP_LABELS: Record<string, string> = {
  revenue: "营收路径",
  margin: "营业利润率",
  reinvestment: "再投资与资本开支",
  discountRate: "折现率",
  capitalStructure: "资本结构与股本",
  multiplesAndWeights: "相对倍数与权重",
  residual: "交互项与残差",
};
const EVENT_LABELS: Record<string, string> = {
  "filing.material.ready": "SEC 材料就绪",
  "financials.published": "财务报表更新",
  "transcript.stored": "电话会纪要入库",
  "report.published": "文件分析发布",
  "map.derived": "财报拆解更新",
  "fundamentals.updated": "基本面指标更新",
  "tree.published": "业务脑图发布",
  "business.guide.published": "业务地图发布",
  "macro.published": "宏观估值锚更新",
  "feature.settings": "开关/估值输入变更",
};
const TRIGGER_OUTCOME_META: Record<ValuationTriggerOutcome, { label: string; tone: "up" | "down" | "warn" | "neutral" }> = {
  ready_to_run: { label: "待触发重估", tone: "warn" },
  up_to_date: { label: "已最新无需重估", tone: "up" },
  waiting_lower_layers: { label: "等待下层稳态", tone: "neutral" },
  held_back_method_change: { label: "方法升级节流等待中", tone: "neutral" },
  paused: { label: "自动调度已暂停", tone: "warn" },
  disabled: { label: "未启用自动估值", tone: "down" },
  missing_input: { label: "缺少财务基期输入", tone: "down" },
};
const GUIDE_REASON_LABELS: Record<string, string> = {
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
const FALLBACK_EXPANDED: readonly ValuationStageModuleId[] = ["thesis", "expectations_gap", "scenarios", "catalysts_risks"];
const FALLBACK_COLLAPSED: readonly ValuationStageModuleId[] = ["triangulation", "sensitivity", "valuation_bridge", "dimensions_radar", "postmortem", "model_notes"];
const KNOWN_MODULE_IDS = new Set<ValuationStageModuleId>([...FALLBACK_EXPANDED, ...FALLBACK_COLLAPSED]);
const MODULE_TITLES: Record<ValuationStageModuleId, string> = {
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

const muted = "text-sm text-muted-foreground";
const numFont = "tabular-nums";

function usePublicFeed<T>(ticker: string, subpath: string, refreshKey = 0) {
  const url = ticker && subpath ? `/api/business/v1/companies/${encodeURIComponent(ticker)}${subpath}` : "";
  return usePublicFeedCache<T>(url, refreshKey);
}

function fmtMoney(value: number | string | null | undefined, currency = "USD") {
  if (value == null || value === "" || !Number.isFinite(Number(value))) return "—";
  return Intl.NumberFormat("zh-CN", { style: "currency", currency, maximumFractionDigits: 2 }).format(Number(value));
}

function fmtCompactMoney(value: number | null | undefined, currency = "USD") {
  if (value == null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const sign = value < 0 ? "-" : "";
  const prefix = currency === "USD" ? "$" : `${currency} `;
  if (abs >= 1e12) return `${sign}${prefix}${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}${prefix}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${prefix}${(abs / 1e6).toFixed(1)}M`;
  return fmtMoney(value, currency);
}

function fmtCompactCount(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value) || value <= 0) return "—";
  if (value >= 1e9) return `${(value / 1e9).toFixed(2)}B 股`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M 股`;
  return `${Math.round(value).toLocaleString("zh-CN")} 股`;
}

function fmtPct(value: number | null | undefined, digits = 1) {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(digits)}%`;
}

function fmtSignedPct(value: number | null | undefined, digits = 1) {
  if (value == null || !Number.isFinite(value)) return "—";
  const p = value * 100;
  return `${p > 0.05 ? "+" : p < -0.05 ? "-" : ""}${Math.abs(p).toFixed(digits)}%`;
}

function fmtSignedPerShare(delta: number | null | undefined, currency = "USD") {
  if (delta == null || !Number.isFinite(delta)) return "—";
  const prefix = delta > 0.005 ? "+" : delta < -0.005 ? "-" : "";
  return `${prefix}${fmtMoney(Math.abs(delta), currency)}`;
}

function fmtMultiple(value: number | null | undefined) {
  return value == null || !Number.isFinite(value) ? "—" : `${value.toFixed(1)}x`;
}

function fmtDate(value: string | null | undefined) {
  return value ? value.slice(0, 10) : "—";
}

function fmtDateTime(value: string | null | undefined) {
  if (!value) return "—";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  return new Date(ms).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function fmtDuration(seconds: number) {
  if (seconds < 60) return `${seconds} 秒`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} 分钟`;
  return `${(seconds / 3600).toFixed(1)} 小时`;
}

function safeHttps(url: string | null | undefined) {
  return url && url.startsWith("https://") ? url : undefined;
}

function trimmed(value: string | null | undefined) {
  const s = value?.trim();
  return s ? s : null;
}

function isEvidenceId(id: string) {
  return /^(?:[ef][0-9a-f]{4,}|[a-z]+_[a-z0-9_]+)$/i.test(id);
}

type AnyScenarioCase = {
  key: string;
  label: string;
  perShare: number;
  entry: ScenarioEntry | NormalCaseResult;
};

function buildInspectorCases(model: ValuationModelResult): AnyScenarioCase[] {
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

function buildCitationOrder(report: ValuationPublication, model: ValuationModelResult | null, modules: ValuationStageModule[]) {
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

function CitedText({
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

function SectionHeading({ title }: { title: string; emphasis?: ValuationStageModule["emphasis"] }) {
  return (
    <div className="val-section-head">
      <h2 className="text-base font-semibold tracking-tight text-foreground">{title}</h2>
    </div>
  );
}

function buildTimeline<T extends { time: string }>(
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

function resolvedGuideOf(val: ValuationResponse | undefined, report: ValuationPublication): ValuationPriceGuide {
  if (val?.priceGuide && val.priceGuide.reportVersionId === report.versionId) return val.priceGuide;
  const reason = report.model?.fairValueRange?.status === "available" ? "no_quote" : "no_range";
  return { status: "unavailable", reportVersionId: report.versionId, quote: null, reason };
}

function resolvedModelOf(val: ValuationResponse | undefined, report: ValuationPublication): ValuationModelResult | null {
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

function TriggerRequirementsPanel({
  status,
  onCheckFingerprint,
  checkingFingerprint = false,
}: {
  status: ValuationTriggerStatus;
  onCheckFingerprint?: () => void;
  checkingFingerprint?: boolean;
}) {
  const outcome = TRIGGER_OUTCOME_META[status.nextAutoOutcome];
  const shortFp = (fp: string | null) => fp ? fp.slice(0, 10) : "—";
  const gates = [
    {
      label: "1. 开关与定时调度",
      ok: status.enabled && status.automatic && !status.scheduledPaused,
      detail: !status.enabled
        ? "公司估值开关未开启"
        : !status.automatic
          ? "全局调度或工作流未启用"
          : status.scheduledPaused
            ? "定时自动分析处于暂停状态"
            : "已开启自动订阅调度",
    },
    {
      label: "2. 下层稳态等待",
      ok: status.unsettledTasks.length === 0,
      detail: status.unsettledTasks.length > 0 ? `等待中：${status.unsettledTasks.join("、")}` : "财报、文件分析与业务地图已稳定",
    },
    {
      label: "3. 方法变更节流",
      ok: !status.heldBackReason,
      detail: status.heldBackReason
        ? `被拦截：当前未勾选「方法更新时自动重估」`
        : status.reassessOnMethodChange
          ? "已勾选方法更新时自动重估"
          : `同财报期保持现状 (${status.publishedMethodVersion ?? "无"} → ${status.methodVersion})`,
    },
    {
      label: "4. 输入指纹比对",
      ok: status.fingerprintChanged,
      detail: status.currentFingerprint
        ? `当前 ${shortFp(status.currentFingerprint)} · 已发布 ${shortFp(status.publishedFingerprint)}${status.fingerprintChanged ? "（已变更）" : "（一致）"}`
        : `已发布 ${shortFp(status.publishedFingerprint)} · ${status.fingerprintChanged ? "已排队待重估" : "按需检查实时输入"}`,
    },
  ];
  return (
    <section className="flex flex-col gap-3" aria-label="估值重估触发要求">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-foreground">重估门禁</h3>
          <span className="val-badge" data-tone={outcome.tone}>{outcome.label}</span>
          {onCheckFingerprint && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={checkingFingerprint}
              onClick={onCheckFingerprint}
            >
              {checkingFingerprint ? "检查中…" : "检查实时输入指纹"}
            </Button>
          )}
        </div>
        <div className={`flex flex-wrap gap-3 text-xs text-muted-foreground ${numFont}`}>
          <span>版本 {status.methodVersion} / {status.calculatorVersion}</span>
          <span>防抖 {fmtDuration(status.debounceSeconds)} · 最长等待 {fmtDuration(status.maxWaitSeconds)}</span>
        </div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {gates.map(gate => (
          <div key={gate.label}>
            <div className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
              <span>{gate.label}</span>
              <span className={numFont}>{gate.ok ? "满足" : "未满足"}</span>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{gate.detail}</p>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
        <span className={numFont}>
          财报基期：{status.currentPeriodEnd ?? "—"}（已发布：{status.publishedPeriodEnd ?? "—"}）
        </span>
        <span className={numFont}>
          待运行队列：{status.pendingDueAt ? fmtDateTime(status.pendingDueAt) : "暂无排队"}
        </span>
      </div>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer font-medium text-foreground">订阅上游事件（{status.subscribedEvents.length} 类）</summary>
        <p className="mt-2 leading-relaxed">
          {status.subscribedEvents.map(ev => EVENT_LABELS[ev] ?? ev).join(" · ")}
        </p>
      </details>
    </section>
  );
}

function LazyTriggerDisclosure({
  ticker,
  refreshKey,
  onUnauthorized,
  onAuthenticated,
}: {
  ticker: string;
  refreshKey: number;
  onUnauthorized?: () => void;
  onAuthenticated?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{
    key: string;
    status?: ValuationTriggerStatus;
    checking: boolean;
    error?: string;
  }>({ key: "", checking: false });
  const callbacks = useRef({ onUnauthorized, onAuthenticated });
  useEffect(() => {
    callbacks.current = { onUnauthorized, onAuthenticated };
  }, [onUnauthorized, onAuthenticated]);

  const scopeKey = `${ticker}:${refreshKey}`;
  const hasScopeState = state.key === scopeKey && (Boolean(state.status) || Boolean(state.error));
  useEffect(() => {
    if (!open || !ticker || hasScopeState) return;
    const ctrl = new AbortController();
    void adminApi<AiCompanyDetail>(`ai/companies/${encodeURIComponent(ticker)}/valuation?mode=trigger`, { signal: ctrl.signal })
      .then(data => {
        if (ctrl.signal.aborted) return;
        setState({ key: scopeKey, status: data.valuationTrigger, checking: false });
        callbacks.current.onAuthenticated?.();
      })
      .catch(err => {
        if (ctrl.signal.aborted) return;
        if (err instanceof AdminApiError && (err.status === 401 || err.status === 403)) callbacks.current.onUnauthorized?.();
        setState({ key: scopeKey, checking: false, error: err instanceof Error ? err.message : "读取触发状态失败" });
      });
    return () => ctrl.abort();
  }, [open, ticker, scopeKey, hasScopeState]);

  const checkLiveFingerprint = () => {
    if (!ticker || state.checking) return;
    setState(prev => ({ ...prev, key: scopeKey, checking: true, error: undefined }));
    void adminApi<AiCompanyDetail>(`ai/companies/${encodeURIComponent(ticker)}/valuation?mode=trigger&checkFingerprint=1`)
      .then(data => {
        setState({ key: scopeKey, status: data.valuationTrigger, checking: false });
        callbacks.current.onAuthenticated?.();
      })
      .catch(err => {
        if (err instanceof AdminApiError && (err.status === 401 || err.status === 403)) callbacks.current.onUnauthorized?.();
        setState(prev => ({ ...prev, key: scopeKey, checking: false, error: err instanceof Error ? err.message : "检查指纹失败" }));
      });
  };

  const activeState = state.key === scopeKey ? state : null;
  return (
    <details
      className="rounded-lg border border-border/60 px-3 py-2 text-xs text-muted-foreground"
      open={open}
      onToggle={e => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium text-foreground">重估门禁与触发状态</summary>
      <div className="mt-3">
        {!open ? null
          : activeState?.error ? <p className="text-xs text-destructive" role="alert">{activeState.error}</p>
          : activeState?.status ? (
            <TriggerRequirementsPanel
              status={activeState.status}
              onCheckFingerprint={checkLiveFingerprint}
              checkingFingerprint={activeState.checking}
            />
          ) : <p className={muted} role="status">读取触发门禁状态…</p>}
      </div>
    </details>
  );
}

function NormalSpectrumStrip({
  low,
  base,
  high,
  quotePrice,
  quoteDate,
  currency,
  market,
}: {
  low: number;
  base: number;
  high: number;
  quotePrice: number | null;
  quoteDate: string | null;
  currency: string;
  market?: LiveMarketDaily;
}) {
  const valLow = Math.min(low, base, high);
  const valHigh = Math.max(low, base, high);
  const wLow = market?.currency === currency ? market.fiftyTwoWeekLow : null;
  const wHigh = market?.currency === currency ? market.fiftyTwoWeekHigh : null;
  let axisLow = wLow != null ? Math.min(wLow, valLow, quotePrice ?? valLow) : Math.min(valLow, quotePrice ?? valLow);
  let axisHigh = wHigh != null ? Math.max(wHigh, valHigh, quotePrice ?? valHigh) : Math.max(valHigh, quotePrice ?? valHigh);
  if (axisHigh <= axisLow) {
    const pad = Math.max(Math.abs(axisLow) * 0.05, 1);
    axisLow -= pad;
    axisHigh += pad;
  }
  const span = axisHigh - axisLow;
  const pctOf = (v: number) => `${Math.min(100, Math.max(0, ((v - axisLow) / span) * 100)).toFixed(2)}%`;
  const leftPct = Math.min(100, Math.max(0, ((valLow - axisLow) / span) * 100));
  const rightPct = Math.min(100, Math.max(0, ((valHigh - axisLow) / span) * 100));
  return (
    <section aria-label="12 个月正常经营区间光谱">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-semibold text-foreground">12 个月正常经营区间（{currency}）</span>
        <span className={`text-xs text-muted-foreground ${numFont}`}>
          下限 {fmtMoney(low, currency)} · 基准 {fmtMoney(base, currency)} · 上限 {fmtMoney(high, currency)}
        </span>
      </div>
      <div className="val-spectrum-track">
        <div className="val-spectrum-rail">
          <div
            className="val-spectrum-band"
            style={{ left: `${leftPct.toFixed(2)}%`, width: `${Math.max(1.5, rightPct - leftPct).toFixed(2)}%` }}
          />
          <span
            className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-card bg-primary"
            style={{ left: pctOf(base) }}
            title={`基准 ${fmtMoney(base, currency)}`}
          />
          {quotePrice != null && Number.isFinite(quotePrice) && (
            <span
              className="absolute top-1/2 h-5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded bg-foreground"
              style={{ left: pctOf(quotePrice) }}
              title={`参考价 ${fmtMoney(quotePrice, currency)}`}
            />
          )}
        </div>
      </div>
      <div className={`mt-2 flex flex-wrap justify-between gap-2 text-xs text-muted-foreground ${numFont}`}>
        <span>{wLow != null && axisLow === wLow ? `52 周低点 ${fmtMoney(wLow, currency)}` : `区间起点 ${fmtMoney(axisLow, currency)}`}</span>
        {quotePrice != null && Number.isFinite(quotePrice) && (
          <span className="font-medium text-foreground">
            参考价 {fmtMoney(quotePrice, currency)}{quoteDate ? ` (${quoteDate})` : ""}
          </span>
        )}
        <span>{wHigh != null && axisHigh === wHigh ? `52 周高点 ${fmtMoney(wHigh, currency)}` : `区间上限 ${fmtMoney(axisHigh, currency)}`}</span>
      </div>
    </section>
  );
}

function MacroAnchorsSection({
  model,
  currency,
  liveMacro,
  onOpenMacro,
}: {
  model: ValuationModelResult;
  currency: string;
  liveMacro?: MacroStageResponse | null;
  onOpenMacro?: () => void;
}) {
  const anchors = model.macroAnchors;
  const stresses = model.macroStressTests ?? [];
  const liveCurve = liveMacro?.yieldCurveAnalysis ?? null;
  const liveDiscount = liveMacro?.valuationPack?.discountAnchors ?? null;
  const liveAsOf = liveMacro?.asOf ?? null;
  const anchorAsOf = anchors?.asOf ?? null;
  const liveIsNewer = Boolean(liveAsOf && (!anchorAsOf || liveAsOf > anchorAsOf));

  const frozenSlope2y = anchors?.curveSlope10y2yBps ?? null;
  const frozenSlope3m = anchors?.curveSlope10y3mBps ?? null;
  const frozenIsInverted = Boolean(
    anchors
      ? (anchors.yieldCurveInverted ?? ((frozenSlope2y != null && frozenSlope2y < 0) || (frozenSlope3m != null && frozenSlope3m < 0)))
      : false,
  );
  const frozenIsUninverting = anchors?.yieldCurveStatus === "bull_steepening_uninvert";
  const frozenCurveAlert = frozenIsInverted || frozenIsUninverting;

  const liveSlope2y = liveDiscount?.curveSlope10y2yBps ?? null;
  const liveSlope3m = liveDiscount?.curveSlope10y3mBps ?? null;
  const liveIsInverted = Boolean(
    liveCurve
      ? liveCurve.isInverted
      : ((liveSlope2y != null && liveSlope2y < 0) || (liveSlope3m != null && liveSlope3m < 0)),
  );
  const liveIsUninverting = liveCurve?.status === "bull_steepening_uninvert";
  const liveCurveAlert = liveIsInverted || liveIsUninverting;

  const useLiveCurveAlert = liveCurveAlert;
  const showCurveAlert = useLiveCurveAlert || frozenCurveAlert;
  const alertIsInverted = useLiveCurveAlert ? liveIsInverted : frozenIsInverted;
  const alertHeadline = useLiveCurveAlert
    ? (liveCurve?.headlineZh || (liveIsInverted ? "美债收益率曲线处于倒挂预警区间" : "美债收益率曲线解除倒挂"))
    : (anchors?.yieldCurveSummaryZh || (frozenIsInverted ? "美债收益率曲线处于倒挂预警区间" : "美债收益率曲线解除倒挂"));
  const alertImpact = useLiveCurveAlert
    ? (liveCurve?.valuationImpactZh || null)
    : (anchors?.yieldCurveValuationImpactZh || null);
  const alertDays = useLiveCurveAlert
    ? (liveIsInverted && (liveCurve?.inversionDurationDays ?? 0) > 0 ? liveCurve!.inversionDurationDays : null)
    : (frozenIsInverted && (anchors?.curveInversionDays ?? 0) > 0 ? anchors!.curveInversionDays! : null);
  const liveDivergedFromFrozen = Boolean(
    useLiveCurveAlert
    && (!anchors
      || !frozenCurveAlert
      || (liveCurve?.status && anchors.yieldCurveStatus && liveCurve.status !== anchors.yieldCurveStatus)
      || liveIsNewer),
  );
  const frozenNormalizedInLive = Boolean(!useLiveCurveAlert && frozenCurveAlert && liveMacro);

  const extraAlerts = (() => {
    const liveNonCurve = (liveMacro?.signals ?? []).filter(
      (s) => (s.severity === "critical" || s.severity === "alert") && s.category !== "yield_curve",
    );
    const frozenNonCurve = (anchors?.activeMacroSignals ?? []).filter(
      (s) => (s.severity === "critical" || s.severity === "alert") && s.category !== "yield_curve",
    );
    const frozenIds = new Set(frozenNonCurve.map((s) => s.signalId));
    const seen = new Set<string>();
    const merged: Array<{ signalId: string; titleZh: string; valuationImpactZh: string; tag?: string }> = [];

    for (const sig of liveNonCurve) {
      if (seen.has(sig.signalId)) continue;
      seen.add(sig.signalId);
      const isLiveUpdate = Boolean(!anchors || !frozenIds.has(sig.signalId) || liveIsNewer);
      merged.push({
        signalId: sig.signalId,
        titleZh: sig.titleZh,
        valuationImpactZh: sig.valuationImpactZh,
        tag: isLiveUpdate ? "实时" : undefined,
      });
    }
    for (const sig of frozenNonCurve) {
      if (seen.has(sig.signalId)) continue;
      seen.add(sig.signalId);
      merged.push({
        signalId: sig.signalId,
        titleZh: sig.titleZh,
        valuationImpactZh: sig.valuationImpactZh,
        tag: liveMacro ? "报告锚点期" : undefined,
      });
    }
    return merged.slice(0, 4);
  })();

  if (!anchors && !stresses.length && !showCurveAlert && !extraAlerts.length) return null;

  return (
    <section className="flex flex-col gap-3" aria-label="宏观定锚与压力测试">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-foreground">宏观定锚与压力测试</span>
          {anchors && <span className={`text-xs text-muted-foreground ${numFont}`}>锚点截至 {fmtDate(anchors.asOf)}</span>}
          {liveDivergedFromFrozen && liveAsOf && (
            <span className={`val-badge ${numFont}`} data-tone={alertIsInverted ? "down" : "warn"}>
              实时宏观更新 {fmtDate(liveAsOf)}
            </span>
          )}
        </div>
        {onOpenMacro && (
          <Button type="button" size="sm" variant="outline" onClick={onOpenMacro}>
            宏观与估值锚
          </Button>
        )}
      </div>
      {anchors && (
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
          <div>
            <dt className="text-xs text-muted-foreground">10Y 无风险锚</dt>
            <dd className={`mt-0.5 text-sm font-semibold ${numFont}`}>{fmtPct(anchors.riskFree10y, 2)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">隐含 ERP</dt>
            <dd className={`mt-0.5 text-sm font-semibold ${numFont}`}>{fmtPct(anchors.impliedErp, 2)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">HY 信用利差</dt>
            <dd className={`mt-0.5 text-sm font-semibold ${numFont}`}>{anchors.hyOasBps != null ? `${Math.round(anchors.hyOasBps)} bps` : "—"}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">长期名义增长</dt>
            <dd className={`mt-0.5 text-sm font-semibold ${numFont}`}>{fmtPct(anchors.longRunNominalGrowth, 2)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">10Y-2Y 利差</dt>
            <dd className={`mt-0.5 text-sm font-semibold ${numFont} ${frozenSlope2y != null && frozenSlope2y < 0 ? "text-[var(--danger)]" : ""}`}>
              {frozenSlope2y != null ? `${Math.round(frozenSlope2y)} bps` : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted-foreground">10Y-3M 利差</dt>
            <dd className={`mt-0.5 text-sm font-semibold ${numFont} ${frozenSlope3m != null && frozenSlope3m < 0 ? "text-[var(--danger)]" : ""}`}>
              {frozenSlope3m != null ? `${Math.round(frozenSlope3m)} bps` : "—"}
            </dd>
          </div>
        </dl>
      )}
      {showCurveAlert && (
        <div
          className={`rounded-md border p-3 text-xs leading-relaxed ${
            alertIsInverted
              ? "border-[var(--danger)]/40 bg-[var(--danger-soft)]/40"
              : "border-[var(--caution)]/45 bg-[var(--caution-soft)]/35"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className={`flex flex-wrap items-center gap-2 font-semibold ${alertIsInverted ? "text-[var(--danger)]" : "text-[var(--caution)]"}`}>
              <span>{alertHeadline}</span>
              {alertDays != null && (
                <span className="text-muted-foreground">（已持续 {alertDays} 个交易日）</span>
              )}
            </div>
            {useLiveCurveAlert && (liveSlope2y != null || liveSlope3m != null) && (
              <span className={`font-semibold ${numFont} ${alertIsInverted ? "text-[var(--danger)]" : "text-[var(--caution)]"}`}>
                实时 {liveSlope2y != null ? `10Y-2Y ${Math.round(liveSlope2y)}bps` : ""}
                {liveSlope3m != null ? `${liveSlope2y != null ? " · " : ""}10Y-3M ${Math.round(liveSlope3m)}bps` : ""}
              </span>
            )}
          </div>
          {liveDivergedFromFrozen && (
            <p className="mt-1 text-[11px] font-medium text-foreground/85">
              {anchorAsOf
                ? liveIsNewer
                  ? `实时宏观变化（截至 ${fmtDate(liveAsOf)}），晚于本估值报告锚点日期（${fmtDate(anchorAsOf)}）；上方折现参数仍为报告冻结值。`
                  : `实时宏观状态已更新（截至 ${fmtDate(liveAsOf)}），与报告冻结锚点存在差异；上方折现参数仍为报告冻结值。`
                : `实时宏观监控（截至 ${fmtDate(liveAsOf)}）。`}
            </p>
          )}
          {frozenNormalizedInLive && (
            <p className="mt-1 text-[11px] text-muted-foreground">
              报告锚点日期（{fmtDate(anchorAsOf)}）处于曲线预警；最新实时曲线（{fmtDate(liveAsOf)}）已恢复常规。
            </p>
          )}
          {alertImpact && (
            <p className="mt-1 text-muted-foreground">{alertImpact}</p>
          )}
        </div>
      )}
      {extraAlerts.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          {extraAlerts.map((sig) => (
            <div
              key={sig.signalId}
              className="rounded-md border border-[var(--caution)]/40 bg-[var(--caution-soft)]/30 p-2.5 text-xs leading-relaxed"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-foreground">{sig.titleZh}</span>
                {sig.tag && <span className="val-badge shrink-0" data-tone={sig.tag === "实时" ? "warn" : "neutral"}>{sig.tag}</span>}
              </div>
              <p className="mt-0.5 text-muted-foreground">{sig.valuationImpactZh}</p>
            </div>
          ))}
        </div>
      )}
      {stresses.length > 0 && (
        <div className="val-table-wrap mt-3" role="region" aria-label="宏观压力情景表" tabIndex={0}>
          <Table className={numFont}>
            <TableHeader>
              <TableRow>
                <TableHead>压力情景</TableHead>
                <TableHead className="text-right">压力 WACC</TableHead>
                <TableHead className="text-right">每股价值</TableHead>
                <TableHead className="text-right">较基准变动</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {stresses.map(s => (
                <TableRow key={s.id}>
                  <TableCell className="font-medium">{s.labelZh || s.labelEn}</TableCell>
                  <TableCell className="text-right">{fmtPct(s.stressedWacc, 2)}</TableCell>
                  <TableCell className="text-right font-semibold">{fmtMoney(s.stressedPerShare, currency)}</TableCell>
                  <TableCell className="text-right" style={{ color: s.changePercent >= 0 ? "var(--gain)" : "var(--danger)" }}>
                    {`${s.changePercent >= 0 ? "+" : ""}${s.changePercent.toFixed(1)}%`}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}

function ExpectationsGapModule({
  report,
  model,
  currency,
  citationOrder,
  evidenceMap,
  onCite,
}: {
  report: ValuationPublication;
  model: ValuationModelResult | null;
  currency: string;
  citationOrder: Map<string, number>;
  evidenceMap: Map<string, ValuationEvidence>;
  onCite: (e: ValuationEvidence) => void;
}) {
  const frontier = model?.impliedFrontier ?? [];
  const implied = model?.implied ?? null;
  const mc = model?.managementComparison ?? null;
  const peers = model?.peers ?? null;
  const baseGrowth = implied?.baseAverage ?? (frontier[0] ? frontier[0].impliedRevenueGrowth - frontier[0].gapToBase : null);
  const frontierChartData = frontier.map(pt => ({
    label: Math.abs(pt.marginDeltaPp) < 0.05 ? "基准" : `${pt.marginDeltaPp > 0 ? "+" : ""}${pt.marginDeltaPp.toFixed(0)}pp`,
    implied: Number((pt.impliedRevenueGrowth * 100).toFixed(2)),
    base: baseGrowth != null ? Number((baseGrowth * 100).toFixed(2)) : null,
  }));
  const mcMetricLabel = (metric: string) => ({
    revenue: "总营收",
    segment_revenue: "分部营收",
    operating_margin: "营业利润率",
    eps: "每股收益",
    capex: "资本开支",
    fcf: "自由现金流",
    rpo: "RPO",
  }[metric] ?? metric);
  const fmtMcValue = (metric: string, val: number) =>
    metric === "operating_margin" ? fmtPct(val, 1) : metric === "eps" ? fmtMoney(val, currency) : fmtCompactMoney(val, currency);

  return (
    <div className="flex flex-col gap-5">
      {trimmed(report.sections.expectationsGap) && (
        <p className="max-w-[75ch] whitespace-pre-line text-sm leading-relaxed text-foreground">
          <CitedText text={report.sections.expectationsGap} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} />
        </p>
      )}
      {frontier.length > 0 ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">2D 市场隐含营收增速边界</h3>
            {baseGrowth != null && <span className={`text-xs text-muted-foreground ${numFont}`}>基准假设均值 {fmtPct(baseGrowth)}</span>}
          </div>
          <ChartContainer
            className="aspect-auto h-52 w-full"
            config={{
              implied: { label: "隐含增速 (%)", color: "var(--primary)" },
              base: { label: "基准均值 (%)", color: "var(--muted-foreground)" },
            }}
          >
            <LineChart accessibilityLayer data={frontierChartData}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" />
              <YAxis width={48} tickFormatter={v => `${v}%`} />
              <ChartTooltip content={<ChartTooltipContent />} />
              <Line type="monotone" dataKey="implied" stroke="var(--color-implied)" strokeWidth={2} isAnimationActive={false} />
              {baseGrowth != null && <Line type="monotone" dataKey="base" dot={false} stroke="var(--color-base)" strokeDasharray="4 4" isAnimationActive={false} />}
            </LineChart>
          </ChartContainer>
          <div className="val-table-wrap" role="region" aria-label="隐含增速边界明细" tabIndex={0}>
            <Table className={numFont}>
              <TableHeader>
                <TableRow>
                  <TableHead>营业利润率假设</TableHead>
                  <TableHead className="text-right">隐含营收增速</TableHead>
                  <TableHead className="text-right">较基准预期差</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {frontier.map((pt, idx) => (
                  <TableRow key={idx}>
                    <TableCell>
                      {fmtPct(pt.operatingMargin)}{" "}
                      <span className="text-xs text-muted-foreground">
                        ({Math.abs(pt.marginDeltaPp) < 0.05 ? "基准" : `${pt.marginDeltaPp > 0 ? "+" : ""}${pt.marginDeltaPp.toFixed(0)}pp`})
                      </span>
                    </TableCell>
                    <TableCell className="text-right">{fmtPct(pt.impliedRevenueGrowth)}</TableCell>
                    <TableCell className="text-right font-semibold" style={{ color: pt.gapToBase < -0.002 ? "var(--gain)" : pt.gapToBase > 0.002 ? "var(--danger)" : undefined }}>
                      {fmtSignedPct(pt.gapToBase)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : implied && (
        <dl className="grid gap-4 sm:grid-cols-3">
          <div><dt className="text-xs text-muted-foreground">当前股价隐含营收增速</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtPct(implied.implied)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">基准假设均值</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtPct(implied.baseAverage)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">预期差</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtSignedPct(implied.gap)}</dd></div>
        </dl>
      )}

      {mc && (mc.rows.length > 0 || trimmed(mc.explanation)) && (
        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-foreground">管理层公开指引对照</h3>
          {mc.rows.length > 0 && (
            <div className="val-table-wrap" role="region" aria-label="管理层指引对照表" tabIndex={0}>
              <Table className={numFont}>
                <TableHeader>
                  <TableRow>
                    <TableHead>指标 / 财年</TableHead>
                    <TableHead className="text-right">管理层目标</TableHead>
                    <TableHead className="text-right">基准模型</TableHead>
                    <TableHead className="text-right">差异</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {mc.rows.map((row, idx) => (
                    <TableRow key={idx}>
                      <TableCell>{mcMetricLabel(row.metric)} · FY{row.fiscalYear} (Y{row.year})</TableCell>
                      <TableCell className="text-right">{fmtMcValue(row.metric, row.target)}</TableCell>
                      <TableCell className="text-right">{fmtMcValue(row.metric, row.base)}</TableCell>
                      <TableCell className="text-right font-semibold">{fmtSignedPct(row.gap)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {trimmed(mc.explanation) && (
            <p className="max-w-[75ch] text-xs leading-relaxed text-muted-foreground">
              <CitedText text={mc.explanation} trailingIds={mc.evidenceIds} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} />
            </p>
          )}
        </div>
      )}

      {peers && (peers.qualitySpread || (peers.peerQuality?.length ?? 0) > 0) && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold text-foreground">同业基本面质量与估值对照</h3>
            {peers.basis && <span className="text-xs text-muted-foreground">口径：{peers.basis}</span>}
          </div>
          {peers.qualitySpread && (
            <div className="grid gap-4 sm:grid-cols-3">
              {[
                { label: "TTM 营收增速", s: peers.qualitySpread.subjectGrowth, p: peers.qualitySpread.peerMedianGrowth },
                { label: "TTM 营业利润率", s: peers.qualitySpread.subjectMargin, p: peers.qualitySpread.peerMedianMargin },
                { label: "CapEx / EBITDA", s: peers.qualitySpread.subjectCapexToEbitda, p: peers.qualitySpread.peerMedianCapexToEbitda },
              ].map(item => (item.s != null || item.p != null) ? (
                <div key={item.label}>
                  <div className="text-xs text-muted-foreground">{item.label}</div>
                  <div className={`mt-1 flex items-baseline gap-2 text-xs ${numFont}`}>
                    <span className="font-semibold text-foreground">本公司 {fmtPct(item.s)}</span>
                    <span className="text-muted-foreground">同业中位数 {fmtPct(item.p)}</span>
                  </div>
                </div>
              ) : null)}
            </div>
          )}
          {peers.peerQuality && peers.peerQuality.length > 0 && (
            <div className="val-table-wrap" role="region" aria-label="同业对比表" tabIndex={0}>
              <Table className={numFont}>
                <TableHeader>
                  <TableRow>
                    <TableHead>同业</TableHead>
                    <TableHead className="text-right">营收增速</TableHead>
                    <TableHead className="text-right">营业利润率</TableHead>
                    <TableHead className="text-right">CapEx/EBITDA</TableHead>
                    <TableHead className="text-right">EV/EBITDA</TableHead>
                    <TableHead className="text-right">P/E</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {peers.peerQuality.map(peer => (
                    <TableRow key={peer.ticker}>
                      <TableCell className="font-semibold">{peer.ticker}</TableCell>
                      <TableCell className="text-right">{fmtPct(peer.revenueGrowthTtm)}</TableCell>
                      <TableCell className="text-right">{fmtPct(peer.operatingMarginTtm)}</TableCell>
                      <TableCell className="text-right">{fmtPct(peer.capexToEbitdaTtm)}</TableCell>
                      <TableCell className="text-right">{fmtMultiple(peer.evToEbitda)}</TableCell>
                      <TableCell className="text-right">{fmtMultiple(peer.peRatio)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ScenarioInspectorModule({
  report,
  model,
  currency,
  citationOrder,
  evidenceMap,
  onCite,
}: {
  report: ValuationPublication;
  model: ValuationModelResult;
  currency: string;
  citationOrder: Map<string, number>;
  evidenceMap: Map<string, ValuationEvidence>;
  onCite: (e: ValuationEvidence) => void;
}) {
  const cases = useMemo(() => buildInspectorCases(model), [model]);
  const [selectedKey, setSelectedKey] = useState("base");
  const [shareMode, setShareMode] = useState<"revenue" | "ebit">("revenue");
  const activeCase = cases.find(c => c.key === selectedKey) ?? cases.find(c => c.key === "base") ?? cases[0];
  if (!activeCase) return null;

  const entry = activeCase.entry;
  const fcffDrivers = entry.drivers.modelType === "fcff" ? entry.drivers : null;
  const segments = entry.result.segments ?? [];
  const driverSegMap = new Map((fcffDrivers?.segments ?? []).map(s => [s.id, s]));
  const yearly = entry.result.yearly ?? [];
  const chartRows = yearly.map(row => ({
    year: `Y${row.year}`,
    revenue: row.revenue ?? 0,
    capex: fcffDrivers && "capitalPlan" in fcffDrivers.path && fcffDrivers.path.capitalPlan ? (row.capex ?? 0) : (row.reinvestment ?? 0),
    cashFlow: row.cashFlow,
  }));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="选择估值情景">
        {cases.map(item => {
          const active = item.key === activeCase.key;
          return (
            <Button
              key={item.key}
              type="button"
              size="sm"
              variant={active ? "default" : "outline"}
              className={numFont}
              onClick={() => setSelectedKey(item.key)}
            >
              {item.label} · {fmtMoney(item.perShare, currency)}
            </Button>
          );
        })}
      </div>

      <dl className="grid gap-4 py-1 sm:grid-cols-3 lg:grid-cols-6">
        <div><dt className="text-xs text-muted-foreground">加权价值</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtMoney(activeCase.perShare, currency)}</dd></div>
        <div><dt className="text-xs text-muted-foreground">DCF 每股值</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtMoney(entry.result.perShare, currency)}</dd></div>
        <div><dt className="text-xs text-muted-foreground">终值占比</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtPct(entry.result.terminalShare, 0)}</dd></div>
        {"probability" in entry && entry.probability != null && (
          <div><dt className="text-xs text-muted-foreground">概率权重</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtPct(entry.probability, 0)}</dd></div>
        )}
        {entry.result.sotpPerShare != null && Math.abs(entry.result.sotpPerShare) > 1e-6 && (
          <div><dt className="text-xs text-muted-foreground">SOTP 调整</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtSignedPerShare(entry.result.sotpPerShare, currency)}</dd></div>
        )}
        {entry.result.terminalEconomicShares != null && entry.result.terminalEconomicShares > 0 && (
          <div><dt className="text-xs text-muted-foreground">终期稀释股本</dt><dd className={`text-sm font-semibold ${numFont}`}>{fmtCompactCount(entry.result.terminalEconomicShares)}</dd></div>
        )}
      </dl>

      {entry.narrative && (
        <p className="max-w-[75ch] text-sm leading-relaxed text-foreground">
          <CitedText text={entry.narrative} trailingIds={entry.evidenceIds} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} />
        </p>
      )}

      {entry.assumptions && (
        <div className="grid gap-4 md:grid-cols-3">
          {([["营收路径", entry.assumptions.revenue], ["利润率路径", entry.assumptions.margin], ["资本开支路径", entry.assumptions.capex]] as const).map(([label, judge]) => (
            <div key={label}>
              <h4 className="text-xs font-semibold text-foreground">{label}</h4>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                <CitedText text={judge.rationale} trailingIds={judge.evidenceIds} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} />
              </p>
            </div>
          ))}
        </div>
      )}

      {(entry.triggers.length > 0 || entry.invalidation.length > 0) && (
        <div className="grid gap-4 md:grid-cols-2">
          {entry.triggers.length > 0 && (
            <div>
              <h4 className="text-xs font-semibold text-foreground">情景触发信号</h4>
              <ul className="mt-2 list-disc space-y-1 pl-4 text-xs leading-relaxed text-foreground">
                {entry.triggers.map((line, i) => <li key={i}>{line}</li>)}
              </ul>
            </div>
          )}
          {entry.invalidation.length > 0 && (
            <div>
              <h4 className="text-xs font-semibold text-foreground">情景失效条件</h4>
              <ul className="mt-2 list-disc space-y-1 pl-4 text-xs leading-relaxed text-muted-foreground">
                {entry.invalidation.map((line, i) => <li key={i}>{line}</li>)}
              </ul>
            </div>
          )}
        </div>
      )}

      {fcffDrivers && ((fcffDrivers.sotpAdjustments?.length ?? 0) > 0 || fcffDrivers.sharePath) && (
        <div className="grid gap-4 md:grid-cols-2">
          {(fcffDrivers.sotpAdjustments?.length ?? 0) > 0 && (
            <div>
              <h4 className="text-xs font-semibold text-foreground">SOTP 非经营项调整</h4>
              <ul className="mt-2 space-y-2 text-xs">
                {fcffDrivers.sotpAdjustments!.map((item, idx) => (
                  <li key={idx}>
                    <div className={`flex justify-between gap-2 font-medium text-foreground ${numFont}`}>
                      <span>{item.name} ({item.basis})</span>
                      <span>{fmtCompactMoney(item.equityValue, currency)}</span>
                    </div>
                    <p className="text-muted-foreground">
                      <CitedText text={item.rationale} trailingIds={item.evidenceIds} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} />
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {fcffDrivers.sharePath && (
            <div>
              <h4 className="text-xs font-semibold text-foreground">终期稀释股本路径</h4>
              <p className={`mt-1 text-xs font-medium text-foreground ${numFont}`}>
                {fmtCompactCount(model.shares.economic)} → {fmtCompactCount(entry.result.terminalEconomicShares)}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                <CitedText text={fcffDrivers.sharePath.rationale} trailingIds={fcffDrivers.sharePath.evidenceIds} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} />
              </p>
            </div>
          )}
        </div>
      )}

      {segments.length > 0 && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-semibold text-foreground">分部营收与 EBIT 驱动拆解（{segments.length} 个分部）</h4>
            <div className="flex gap-1.5">
              <Button type="button" size="sm" variant={shareMode === "revenue" ? "default" : "outline"} onClick={() => setShareMode("revenue")}>终期营收占比</Button>
              <Button type="button" size="sm" variant={shareMode === "ebit" ? "default" : "outline"} onClick={() => setShareMode("ebit")}>终期 EBIT 占比</Button>
            </div>
          </div>
          <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-secondary">
            {segments.map((seg, idx) => {
              const raw = shareMode === "revenue" ? seg.revenueShareEnd : Math.max(0, seg.ebitShareEnd);
              const total = segments.reduce((s, x) => s + (shareMode === "revenue" ? x.revenueShareEnd : Math.max(0, x.ebitShareEnd)), 0);
              const pct = total > 0 ? (raw / total) * 100 : 0;
              return pct > 0.5 ? (
                <div
                  key={seg.id}
                  style={{ width: `${pct.toFixed(2)}%`, background: `var(--chart-${(idx % 5) + 1})` }}
                  title={`${seg.name}: ${pct.toFixed(1)}%`}
                />
              ) : null;
            })}
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            {segments.map(seg => {
              const last = seg.yearly.at(-1);
              const drv = driverSegMap.get(seg.id);
              const cagr = last && seg.revenue0 > 0 && last.revenue > 0 ? Math.pow(last.revenue / seg.revenue0, 1 / seg.yearly.length) - 1 : null;
              return (
                <div key={seg.id} className="text-xs">
                  <div className="flex items-baseline justify-between gap-2 font-semibold text-foreground">
                    <span>{seg.name}</span>
                    {cagr != null && <span className={numFont}>CAGR {fmtSignedPct(cagr)}</span>}
                  </div>
                  <div className={`mt-1 text-muted-foreground ${numFont}`}>
                    {fmtCompactMoney(seg.revenue0, currency)} → {fmtCompactMoney(last?.revenue, currency)} · 占比 {fmtPct(seg.revenueShareEnd, 0)}
                  </div>
                  <div className={`text-muted-foreground ${numFont}`}>
                    终期 EBIT {fmtCompactMoney(last?.operatingIncome, currency)} ({fmtPct(last?.operatingMargin)}) · EBIT 占比 {fmtPct(seg.ebitShareEnd, 0)}
                  </div>
                  {drv?.rationale && (
                    <p className="mt-1.5 leading-relaxed text-muted-foreground">
                      <CitedText text={drv.rationale} trailingIds={drv.evidenceIds} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} />
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {yearly.length > 0 && (
        <div className="flex flex-col gap-3">
          {fcffDrivers && (
            <ChartContainer
              className="aspect-auto h-52 w-full"
              config={{
                revenue: { label: "营收", color: "var(--chart-1)" },
                capex: { label: "资本开支 / 再投资", color: "var(--chart-3)" },
                cashFlow: { label: "自由现金流", color: "var(--gain)" },
              }}
            >
              <BarChart accessibilityLayer data={chartRows}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="year" />
                <YAxis width={64} tickFormatter={v => fmtCompactMoney(Number(v), currency)} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <Bar dataKey="revenue" fill="var(--color-revenue)" radius={2} isAnimationActive={false} />
                <Bar dataKey="capex" fill="var(--color-capex)" radius={2} isAnimationActive={false} />
                <Bar dataKey="cashFlow" radius={2} isAnimationActive={false}>
                  {chartRows.map((row, idx) => (
                    <Cell key={idx} fill={row.cashFlow >= 0 ? "var(--gain)" : "var(--danger)"} />
                  ))}
                </Bar>
              </BarChart>
            </ChartContainer>
          )}
          <div className="val-table-wrap" role="region" aria-label="逐年经营路径明细表" tabIndex={0}>
            <Table className={numFont}>
              <TableHeader>
                <TableRow>
                  <TableHead>年份</TableHead>
                  <TableHead className="text-right">收入</TableHead>
                  <TableHead className="text-right">税后营业利润</TableHead>
                  <TableHead className="text-right">资本开支 / 再投资</TableHead>
                  <TableHead className="text-right">自由现金流</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {yearly.map(row => (
                  <TableRow key={row.year}>
                    <TableCell>第 {row.year} 年</TableCell>
                    <TableCell className="text-right">{fmtCompactMoney(row.revenue, report.currency)}</TableCell>
                    <TableCell className="text-right">{fmtCompactMoney(row.nopat, report.currency)}</TableCell>
                    <TableCell className="text-right">{fmtCompactMoney(row.capex ?? row.reinvestment, report.currency)}</TableCell>
                    <TableCell className="text-right font-semibold" style={{ color: row.cashFlow >= 0 ? "var(--gain)" : "var(--danger)" }}>
                      {fmtCompactMoney(row.cashFlow, report.currency)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      )}
    </div>
  );
}

function TriangulationModule({
  model,
  referencePrice,
  currency,
  citationOrder,
  evidenceMap,
  onCite,
}: {
  model: ValuationModelResult;
  referencePrice: number | null;
  currency: string;
  citationOrder: Map<string, number>;
  evidenceMap: Map<string, ValuationEvidence>;
  onCite: (e: ValuationEvidence) => void;
}) {
  const [preset, setPreset] = useState<"judged" | "dcf" | "equal">("judged");
  const methods = model.methods ?? [];
  const applicable = methods.filter(m => m.low != null && m.base != null && m.high != null);
  const weightOf = (method: typeof methods[number]) => {
    if (preset === "judged") return model.triangulation?.weights[method.method] ?? method.weight;
    if (preset === "dcf") return method.method === "dcf" ? 1 : 0;
    return applicable.some(a => a.method === method.method) ? 1 / Math.max(1, applicable.length) : 0;
  };
  const composite = (() => {
    if (preset === "judged" && model.triangulation) {
      return { low: model.triangulation.low, base: model.triangulation.base, high: model.triangulation.high };
    }
    const items = applicable.map(m => ({ m, w: weightOf(m) })).filter(x => x.w > 0);
    const total = items.reduce((s, x) => s + x.w, 0);
    if (total <= 0) return null;
    return {
      low: items.reduce((s, x) => s + (x.w / total) * x.m.low!, 0),
      base: items.reduce((s, x) => s + (x.w / total) * x.m.base!, 0),
      high: items.reduce((s, x) => s + (x.w / total) * x.m.high!, 0),
    };
  })();

  const rows = [
    ...methods.map(m => ({ id: m.method, title: METHOD_LABELS[m.method] ?? m.label, weight: weightOf(m), low: m.low, base: m.base, high: m.high, isComp: false })),
    ...(composite ? [{ id: "composite", title: preset === "judged" ? "多方法加权综合" : "本地权重对照预览", weight: 1, ...composite, isComp: true }] : []),
  ];
  const vals = rows.flatMap(r => [r.low, r.base, r.high]).filter((v): v is number => v != null && Number.isFinite(v));
  if (referencePrice != null && referencePrice > 0) vals.push(referencePrice);
  const loBound = vals.length ? Math.max(0, Math.min(...vals) * 0.92) : 0;
  const hiBound = vals.length ? Math.max(...vals) * 1.08 : 1;
  const span = Math.max(hiBound - loBound, 1);
  const frac = (v: number) => `${Math.min(100, Math.max(0, ((v - loBound) / span) * 100)).toFixed(2)}%`;

  return (
    <div className="flex flex-col gap-3">
      {applicable.length >= 2 && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant={preset === "judged" ? "default" : "outline"} onClick={() => setPreset("judged")}>评审权重</Button>
          <Button type="button" size="sm" variant={preset === "dcf" ? "default" : "outline"} onClick={() => setPreset("dcf")}>纯 DCF</Button>
          <Button type="button" size="sm" variant={preset === "equal" ? "default" : "outline"} onClick={() => setPreset("equal")}>均权对照</Button>
        </div>
      )}
      <div className="space-y-3">
        {rows.map(row => (
          <div key={row.id} className={row.isComp ? "pt-2" : ""}>
            <div className={`flex flex-wrap items-baseline justify-between gap-2 text-xs ${numFont}`}>
              <span className="font-semibold text-foreground">{row.title} · 权重 {fmtPct(row.weight, 0)}</span>
              <span className="text-muted-foreground">
                {row.base != null ? `基准 ${fmtMoney(row.base, currency)}` : "不适用"}
                {row.low != null && row.high != null ? ` (${fmtMoney(row.low, currency)}–${fmtMoney(row.high, currency)})` : ""}
              </span>
            </div>
            <div className="relative mt-1.5 h-3 w-full rounded-full bg-secondary">
              {row.low != null && row.high != null && (
                <div
                  className="val-spectrum-band"
                  style={{
                    left: frac(Math.min(row.low, row.high)),
                    width: `${Math.max(2, ((Math.max(row.low, row.high) - Math.min(row.low, row.high)) / span) * 100).toFixed(2)}%`,
                  }}
                />
              )}
              {row.base != null && (
                <span className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary" style={{ left: frac(row.base) }} />
              )}
              {referencePrice != null && referencePrice > 0 && (
                <span className="absolute top-0 h-3 w-0.5 bg-foreground" style={{ left: frac(referencePrice) }} title={`参考价 ${fmtMoney(referencePrice, currency)}`} />
              )}
            </div>
          </div>
        ))}
      </div>
      {model.triangulation?.dispersion != null && (
        <p className={`text-xs text-muted-foreground ${numFont}`}>
          方法间基准离散度 {model.triangulation.dispersion.toFixed(2)}x{model.triangulation.dispersion > 2 ? "（高于 2.0x 警戒线，请重点检视权重）" : "（收敛）"}
        </p>
      )}
      {model.consensus && (
        <p className={`text-xs text-muted-foreground ${numFont}`}>
          卖方一致目标价均值 {fmtMoney(model.consensus.mean, currency)}
          {model.consensus.low != null && model.consensus.high != null ? `（区间 ${fmtMoney(model.consensus.low, currency)}–${fmtMoney(model.consensus.high, currency)}）` : ""}
          {model.consensus.count != null ? ` · ${model.consensus.count} 家机构` : ""}
          {model.consensus.evidenceId && evidenceMap.has(model.consensus.evidenceId) && (
            <CitedText text="" trailingIds={[model.consensus.evidenceId]} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} />
          )}
        </p>
      )}
      {model.methodWeights && (
        <details className="text-xs">
          <summary className="cursor-pointer font-medium text-muted-foreground">各估值方法权重依据</summary>
          <div className="mt-2 space-y-2">
            {(["dcf", "ev_ebitda_forward", "pe_forward"] as const).map(key => {
              const item = model.methodWeights?.[key];
              if (!item?.rationale) return null;
              return (
                <div key={key}>
                  <span className={`font-semibold text-foreground ${numFont}`}>{METHOD_LABELS[key]} ({fmtPct(item.weight, 0)})：</span>
                  <CitedText text={item.rationale} trailingIds={item.evidenceIds} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={onCite} className="text-muted-foreground" />
                </div>
              );
            })}
          </div>
        </details>
      )}
    </div>
  );
}

function SensitivityModule({ model, referencePrice, currency }: { model: ValuationModelResult; referencePrice: number | null; currency: string }) {
  const [selected, setSelected] = useState<{ r: number; c: number } | null>(null);
  const grid = model.sensitivityGrid;
  if (!grid || !grid.rowLabels.length || !grid.colLabels.length) {
    return (
      <div className="val-table-wrap" role="region" aria-label="单因素敏感性表" tabIndex={0}>
        <Table className={numFont}>
          <TableHeader><TableRow><TableHead>因子</TableHead><TableHead>步长</TableHead><TableHead className="text-right">每股价值</TableHead><TableHead className="text-right">变动幅度</TableHead></TableRow></TableHeader>
          <TableBody>
            {model.sensitivities.map((s, idx) => (
              <TableRow key={idx}>
                <TableCell>{FACTOR_LABELS[s.factor] ?? s.factor}</TableCell>
                <TableCell>{s.step}</TableCell>
                <TableCell className="text-right">{fmtMoney(s.perShare, currency)}</TableCell>
                <TableCell className="text-right">{fmtSignedPct(s.changePercent)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    );
  }
  const anchor = referencePrice && referencePrice > 0 ? referencePrice : model.range.base;
  const isZero = (lbl: string) => ["0", "0pp", "0.0pp", "+0pp", "0%", "基准"].includes(lbl.trim().toLowerCase());
  const centerR = Math.max(0, grid.rowLabels.findIndex(isZero));
  const centerC = Math.max(0, grid.colLabels.findIndex(isZero));
  const selVal = selected ? grid.values[selected.r]?.[selected.c] ?? null : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>行：{FACTOR_LABELS[grid.rowFactor] ?? grid.rowFactor} · 列：{FACTOR_LABELS[grid.colFactor] ?? grid.colFactor}</span>
        <span>单位：{currency}/股</span>
      </div>
      <div className="grid gap-1.5 overflow-x-auto" style={{ gridTemplateColumns: `80px repeat(${grid.colLabels.length}, minmax(64px, 1fr))` }}>
        <div className="text-xs text-muted-foreground" />
        {grid.colLabels.map((lbl, c) => (
          <div key={c} className={`text-center text-xs ${c === centerC ? "font-semibold text-foreground" : "text-muted-foreground"} ${numFont}`}>{lbl}</div>
        ))}
        {grid.rowLabels.map((rLbl, r) => (
          <div key={r} className="contents">
            <div className={`flex items-center text-xs ${r === centerR ? "font-semibold text-foreground" : "text-muted-foreground"} ${numFont}`}>{rLbl}</div>
            {grid.colLabels.map((_, c) => {
              const v = grid.values[r]?.[c] ?? null;
              const ratio = v != null && anchor > 0 ? (v - anchor) / anchor : 0;
              const bg = v == null ? "var(--secondary)" : ratio > 0.005 ? "var(--gain-soft)" : ratio < -0.005 ? "var(--danger-soft)" : "var(--card)";
              const color = v == null ? "var(--muted-foreground)" : ratio > 0.005 ? "var(--gain)" : ratio < -0.005 ? "var(--danger)" : "var(--foreground)";
              return (
                <button
                  key={`${r}-${c}`}
                  type="button"
                  className="val-heatmap-cell"
                  data-center={r === centerR && c === centerC ? "true" : undefined}
                  data-selected={selected?.r === r && selected?.c === c ? "true" : undefined}
                  style={{ background: bg, color }}
                  onClick={() => setSelected(cur => cur?.r === r && cur?.c === c ? null : { r, c })}
                >
                  {v != null && Number.isFinite(v) ? v.toFixed(1) : "—"}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {selected && (
        <div className={`text-xs ${numFont}`}>
          {(FACTOR_LABELS[grid.rowFactor] ?? grid.rowFactor)} {grid.rowLabels[selected.r]} × {(FACTOR_LABELS[grid.colFactor] ?? grid.colFactor)} {grid.colLabels[selected.c]}：
          <strong>{selVal != null ? ` ${fmtMoney(selVal, currency)}` : " 触发约束无解"}</strong>
          {selVal != null && anchor > 0 ? `（较锚点 ${fmtSignedPct((selVal - anchor) / anchor)}）` : ""}
        </div>
      )}
    </div>
  );
}

function DimensionsRadarModule({
  report,
  citationOrder,
  evidenceMap,
  onCite,
}: {
  report: ValuationPublication;
  citationOrder: Map<string, number>;
  evidenceMap: Map<string, ValuationEvidence>;
  onCite: (e: ValuationEvidence) => void;
}) {
  const [selectedKey, setSelectedKey] = useState<string>(report.dimensions[0]?.key ?? "businessQuality");
  const complete = report.reportStatus === "ready" && report.weightedScore != null && DIMENSION_KEYS.every(k => report.dimensions.some(d => d.key === k && d.score != null));
  const activeDim = report.dimensions.find(d => d.key === selectedKey) ?? report.dimensions[0];

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,320px)_1fr]">
      <div>
        {complete && (
          <ChartContainer className="h-60 w-full" config={{ score: { label: "评分", color: "var(--primary)" } }}>
            <RadarChart data={report.dimensions.map(d => ({ label: DIMENSION_LABELS[d.key]?.label ?? d.key, score: d.score }))}>
              <PolarGrid />
              <PolarAngleAxis dataKey="label" />
              <PolarRadiusAxis domain={[0, 10]} tick={false} />
              <Radar dataKey="score" fill="var(--color-score)" fillOpacity={0.14} stroke="var(--color-score)" isAnimationActive={false} />
              <ChartTooltip content={<ChartTooltipContent />} />
            </RadarChart>
          </ChartContainer>
        )}
        <div className="mt-2 flex flex-wrap gap-1.5">
          {report.dimensions.map(d => (
            <Button
              key={d.key}
              type="button"
              size="sm"
              variant={activeDim?.key === d.key ? "default" : "outline"}
              className={numFont}
              onClick={() => setSelectedKey(d.key)}
            >
              {DIMENSION_LABELS[d.key]?.label ?? d.key} · {d.score ?? "—"}
            </Button>
          ))}
        </div>
      </div>
      {activeDim && (
        <div className="flex flex-col gap-2">
          <div className={`flex flex-wrap items-baseline justify-between gap-2 ${numFont}`}>
            <span className="font-semibold text-foreground">
              {DIMENSION_LABELS[activeDim.key]?.label ?? activeDim.key}
              {DIMENSION_LABELS[activeDim.key] ? ` · 权重 ${fmtPct(DIMENSION_LABELS[activeDim.key]!.weight, 0)}` : ""}
              {activeDim.confidence ? ` · 置信度 ${CONFIDENCE_LABELS[activeDim.confidence] ?? activeDim.confidence}` : ""}
            </span>
            <span className="text-base font-bold text-foreground">{activeDim.score != null ? `${activeDim.score.toFixed(1)}/10` : "—"}</span>
          </div>
          <p className="text-sm leading-relaxed text-foreground">
            <CitedText
              text={activeDim.rationale}
              trailingIds={[...activeDim.supportingEvidenceIds, ...activeDim.counterEvidenceIds]}
              citationOrder={citationOrder}
              evidenceMap={evidenceMap}
              onCite={onCite}
            />
          </p>
          {activeDim.gaps.map((g, i) => <p key={i} className="text-xs text-muted-foreground">缺口：{g}</p>)}
          {activeDim.nextCheck && <p className="text-xs text-muted-foreground">下一验证点：{activeDim.nextCheck}</p>}
        </div>
      )}
    </div>
  );
}

function resolveModules(report: ValuationPublication, model: ValuationModelResult | null): ValuationStageModule[] {
  const isAvailable = (id: ValuationStageModuleId) => {
    if (id === "thesis") return Boolean(trimmed(report.sections.summary) || trimmed(report.sections.thesis));
    if (id === "expectations_gap") return Boolean(trimmed(report.sections.expectationsGap) || (model?.impliedFrontier?.length ?? 0) > 0 || model?.implied || model?.managementComparison || model?.peers);
    if (id === "scenarios") return Boolean(model && buildInspectorCases(model).length > 0);
    if (id === "triangulation") return Boolean(model && ((model.methods?.length ?? 0) > 0 || model.triangulation));
    if (id === "sensitivity") return Boolean(model && (model.sensitivityGrid || model.sensitivities.length > 0));
    if (id === "valuation_bridge") return Boolean(model?.valuationBridge);
    if (id === "catalysts_risks") return Boolean(report.redTeamReview || report.sections.catalysts.length || report.sections.counterEvidence.length || report.sections.nextChecks.length);
    if (id === "dimensions_radar") return report.dimensions.length > 0;
    if (id === "postmortem") return (report.postmortem?.length ?? 0) > 0;
    if (id === "model_notes") return Boolean(trimmed(report.sections.modelNotes) || (model?.limitations.length ?? 0) > 0 || (model?.gates?.some(g => g.status !== "pass") ?? false));
    return false;
  };
  const layout: ValuationStageLayout | undefined = report.stageLayout;
  if (layout?.modules.length) {
    const seen = new Set<ValuationStageModuleId>();
    const out: ValuationStageModule[] = [];
    for (const mod of layout.modules) {
      if (!KNOWN_MODULE_IDS.has(mod.id) || seen.has(mod.id) || !isAvailable(mod.id)) continue;
      seen.add(mod.id);
      out.push(mod);
    }
    if (out.length) return out;
  }
  return [
    ...FALLBACK_EXPANDED.map(id => ({ id, presentation: "expanded" as const })),
    ...FALLBACK_COLLAPSED.map(id => ({ id, presentation: "collapsed" as const })),
  ].filter(mod => isAvailable(mod.id));
}

function modulePreview(id: ValuationStageModuleId, report: ValuationPublication, model: ValuationModelResult | null, currency: string) {
  if (id === "dimensions_radar" && report.weightedScore != null) return `${report.weightedScore.toFixed(1)}/10`;
  if (id === "triangulation" && model) {
    const disp = model.triangulation?.dispersion;
    return `${model.methods?.length ?? 0} 种方法${disp != null ? ` · 离散度 ${disp.toFixed(2)}x` : ""}`;
  }
  if (id === "valuation_bridge" && model?.valuationBridge) return fmtSignedPerShare(model.valuationBridge.totalDelta, currency);
  if (id === "sensitivity" && model?.sensitivityGrid) return `${model.sensitivityGrid.rowLabels.length}×${model.sensitivityGrid.colLabels.length} 矩阵`;
  if (id === "postmortem" && report.postmortem?.length) return `${report.postmortem.length} 项校准`;
  if (id === "model_notes") {
    const flags = model?.gates?.filter(g => g.status !== "pass").length ?? 0;
    return flags > 0 ? `${flags} 项风控提示` : "方法说明";
  }
  return null;
}

type ValuationVersionsListPayload = {
  schemaVersion: "valuation-versions.v1";
  ticker: string;
  items: ValuationVersionSummary[];
  nextCursor: string | null;
};

type ValuationVersionDetailPayload = {
  schemaVersion: "valuation-version.v1";
  ticker: string;
  report: ValuationPublication;
  researchStatus: ValuationResponse["researchStatus"];
};

const HEX_VERSION = /^[0-9a-f]{8,64}$/;

const EVIDENCE_KIND_LABELS: Record<ValuationEvidence["kind"], string> = {
  sec: "SEC",
  web: "网络",
  fact: "事实",
};

function fmtCompactDateTime(value: string | null | undefined) {
  if (!value) return "—";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(ms));
  const get = (t: Intl.DateTimeFormatPartTypes) => parts.find(p => p.type === t)?.value ?? "";
  return `${get("year")}/${get("month")}/${get("day")} ${get("hour")}:${get("minute")}`;
}

function initialVersionFromUrl(): string | null {
  try {
    const raw = new URLSearchParams(window.location.search).get("version");
    return raw && HEX_VERSION.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

function initialPanelFromUrl(): SplitInspectorPanel | null {
  try {
    return parseInspectorPanel(new URLSearchParams(window.location.search).get("panel"));
  } catch {
    return null;
  }
}

function syncValuationRouteUrl(versionId: string | null, panel: SplitInspectorPanel | null, push = false) {
  try {
    const url = new URL(window.location.href);
    if (versionId) url.searchParams.set("version", versionId);
    else url.searchParams.delete("version");
    if (panel) url.searchParams.set("panel", panel);
    else url.searchParams.delete("panel");
    const next = `${url.pathname}${url.search}${url.hash}`;
    if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      if (push) window.history.pushState(null, "", next);
      else window.history.replaceState(null, "", next);
    }
  } catch {
    /* ignore history failures */
  }
}

function mergeVersionLists(...lists: ReadonlyArray<readonly ValuationVersionSummary[] | undefined>): ValuationVersionSummary[] {
  const byId = new Map<string, ValuationVersionSummary>();
  for (const list of lists) {
    for (const item of list ?? []) {
      const prev = byId.get(item.versionId);
      if (!prev || (!prev.normalRange && item.normalRange) || (!prev.stressRange && item.stressRange)) {
        byId.set(item.versionId, item);
      }
    }
  }
  return [...byId.values()].sort((a, b) => b.generatedAt.localeCompare(a.generatedAt) || a.versionId.localeCompare(b.versionId));
}

function versionOptionText(v: ValuationVersionSummary, currentVersionId: string | null | undefined, currency: string) {
  const currentTag = v.versionId === currentVersionId ? " · 当前线上" : "";
  const baseText = v.normalRange
    ? ` · 基准 ${fmtMoney(v.normalRange.base, currency)}`
    : v.stressRange
      ? ` · 基准 ${fmtMoney(v.stressRange.base, currency)}`
      : "";
  return `${fmtCompactDateTime(v.generatedAt)}${currentTag} · ${v.versionId.slice(0, 7)}${baseText}`;
}

export function ValuationReportStage({
  report,
  val,
  market,
  liveMacro,
  triggerStatus,
  triggerPanel,
  onOpenMacro,
  compact = false,
  hideEvidenceList = false,
  inspectedEvidence,
  onInspectEvidence,
  isHistorical = false,
  historicalResearchStatus,
  versions,
  currentVersionId,
  selectedVersionId,
  onSelectVersion,
  hasMoreVersions = false,
  loadingMoreVersions = false,
  onLoadMoreVersions,
  children,
}: {
  report: ValuationPublication;
  val?: ValuationResponse;
  market?: LiveMarketDaily;
  liveMacro?: MacroStageResponse | null;
  triggerStatus?: ValuationTriggerStatus;
  triggerPanel?: ReactNode;
  onOpenMacro?: () => void;
  compact?: boolean;
  hideEvidenceList?: boolean;
  inspectedEvidence?: ValuationEvidence | null;
  onInspectEvidence?: (evidence: ValuationEvidence | null) => void;
  isHistorical?: boolean;
  historicalResearchStatus?: ValuationResponse["researchStatus"];
  versions?: ValuationVersionSummary[];
  currentVersionId?: string | null;
  selectedVersionId?: string | null;
  onSelectVersion?: (versionId: string) => void;
  hasMoreVersions?: boolean;
  loadingMoreVersions?: boolean;
  onLoadMoreVersions?: () => void;
  children?: ReactNode;
}) {
  const [localEvidence, setLocalEvidence] = useState<ValuationEvidence | null>(null);
  const openEvidence = inspectedEvidence !== undefined ? inspectedEvidence : localEvidence;
  const setOpenEvidence = onInspectEvidence ?? setLocalEvidence;
  const activeModel = isHistorical
    ? (report.reportStatus === "ready" && (!historicalResearchStatus || historicalResearchStatus === "valid" || historicalResearchStatus === "review_required") ? report.model : null)
    : val
      ? resolvedModelOf(val, report)
      : (report.reportStatus === "ready" ? report.model : null);
  const guide = isHistorical ? undefined : resolvedGuideOf(val, report);
  const currency = activeModel?.currency ?? report.currency ?? "USD";
  const modules = useMemo(() => resolveModules(report, activeModel), [report, activeModel]);
  const evidenceMap = useMemo(() => new Map(report.evidence.map(e => [e.evidenceId, e])), [report.evidence]);
  const citationOrder = useMemo(() => buildCitationOrder(report, activeModel, modules), [report, activeModel, modules]);

  const quote = isHistorical ? report.quote : (guide?.quote ?? report.quote);
  const livePrice = isHistorical ? (quote?.price ?? activeModel?.range.price ?? null) : (market?.livePrice ?? quote?.price ?? activeModel?.range.price ?? null);
  const prevClose = isHistorical ? undefined : market?.previousClose;
  const dayChange = livePrice != null && prevClose != null && prevClose > 0 ? (livePrice - prevClose) / prevClose : null;
  const fair = activeModel?.fairValueRange?.status === "available" ? activeModel.fairValueRange : null;
  const displayRange = Boolean(fair && (isHistorical || !val || guide?.status === "available" || ["no_quote", "unusable_quote", "stale_quote", "currency_mismatch"].includes(guide?.reason ?? "")));
  const versionHistory = versions ?? val?.versions ?? [];
  const chartData = !compact && market?.bars.length
    ? buildTimeline(market.bars, versionHistory, report, displayRange ? { low: fair!.low, base: fair!.base, high: fair!.high } : null)
    : [];
  const badge = VERDICT_BADGE[report.verdict];
  const attempt = val?.latestAttempt;
  const activeHistoryId = selectedVersionId ?? report.versionId;
  const currentId = currentVersionId ?? val?.report?.versionId ?? null;

  return (
    <div className="val-stage">
      {!isHistorical && val?.outdated && (
        <div className="val-banner" data-tone="info" role="status">
          <strong>新的评估正在进行。</strong> 下方仍保留上一期完整估值模型供参考。
        </div>
      )}
      {!isHistorical && !val?.outdated && attempt && attempt.updatedAt > report.generatedAt && ["failed", "empty", "superseded", "cancelled"].includes(attempt.status) && (
        <div className="val-banner" data-tone="warn" role="status">
          <strong>{fmtDateTime(attempt.updatedAt)} 的评估未替换当前版本（{attempt.status}）。</strong>{" "}
          {attempt.errorCode ? `原因：${attempt.errorCode}。` : ""}当前沿用 {fmtDate(report.researchAsOf)} 发布版本。
        </div>
      )}
      {((!isHistorical && val?.researchStatus === "review_required") || (isHistorical && historicalResearchStatus === "review_required")) && (
        <div className="val-banner" data-tone="warn" role="status">
          <strong>宏观锚发生重大变动，估值正在排队重算。</strong> 下方保留该期完整模型供参考。
        </div>
      )}

      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-wrap items-baseline gap-3">
          <p className={`text-3xl font-semibold text-foreground ${numFont}`}>{fmtMoney(livePrice, currency)}</p>
          {dayChange != null && (
            <span className={`text-sm font-semibold ${numFont}`} style={{ color: dayChange >= 0 ? "var(--gain)" : "var(--danger)" }}>
              {fmtSignedPct(dayChange, 2)}
            </span>
          )}
          <time className="text-xs text-muted-foreground">
            {isHistorical ? `历史快照参考价 · ${quote?.priceDate ?? fmtDate(report.researchAsOf)}` : (market?.liveDate ?? quote?.priceDate ?? fmtDate(report.researchAsOf))}
          </time>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="val-badge" data-tone={badge.tone}>{badge.label}</span>
          <span className={`text-xs text-muted-foreground ${numFont}`}>
            {report.weightedScore != null ? `评分 ${report.weightedScore.toFixed(1)}/10 · ` : ""}
            置信度 {CONFIDENCE_LABELS[report.confidence] ?? report.confidence} · 财报期 {report.financialPeriodEnd} · 发布 {fmtDateTime(report.generatedAt)} · {report.methodVersion} / {report.calculatorVersion}
          </span>
        </div>
      </header>

      {activeModel && (
        <div className="grid gap-6">
          <dl className="grid gap-4 py-1 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <dt className="text-xs text-muted-foreground">安全边际</dt>
              <dd className={`text-base font-bold ${numFont}`} style={{ color: (activeModel.range.marginOfSafety ?? 0) >= 0 ? "var(--gain)" : "var(--danger)" }}>
                {fmtSignedPct(activeModel.range.marginOfSafety)}
              </dd>
              <dd className={`text-xs text-muted-foreground ${numFont}`}>基准 {fmtMoney(activeModel.range.base, currency)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">概率加权期望</dt>
              <dd className={`text-base font-bold text-foreground ${numFont}`}>{fmtMoney(activeModel.range.expected ?? activeModel.range.base, currency)}</dd>
              <dd className={`text-xs text-muted-foreground ${numFont}`}>期望空间 {fmtSignedPct(activeModel.range.expectedUpside ?? activeModel.range.baseUpside)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">悲观情景保护</dt>
              <dd className={`text-base font-bold ${numFont}`} style={{ color: (activeModel.range.downsideCoverage ?? -1) >= 0 ? "var(--gain)" : "var(--danger)" }}>
                {fmtSignedPct(activeModel.range.downsideCoverage)}
              </dd>
              <dd className={`text-xs text-muted-foreground ${numFont}`}>压力区间 {fmtMoney(activeModel.range.low, currency)} – {fmtMoney(activeModel.range.high, currency)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">12 个月正常经营区间</dt>
              <dd className={`text-base font-bold text-foreground ${numFont}`}>
                {displayRange && fair ? `${fmtMoney(fair.low, currency)} – ${fmtMoney(fair.high, currency)}` : "—"}
              </dd>
              <dd className={`text-xs text-muted-foreground ${numFont}`}>
                {guide?.status === "unavailable" ? (GUIDE_REASON_LABELS[guide.reason] ?? guide.reason) : `基准 ${fmtMoney(activeModel.range.base, currency)} · 折现率 ${fmtPct(activeModel.discountRate.value)}`}
              </dd>
            </div>
          </dl>

          {displayRange && fair && (
            <NormalSpectrumStrip
              low={fair.low}
              base={fair.base}
              high={fair.high}
              quotePrice={quote?.price ?? activeModel.range.price}
              quoteDate={quote?.priceDate ?? null}
              currency={currency}
              market={isHistorical ? undefined : market}
            />
          )}

          {chartData.length > 0 && (
            <section aria-label="实时股价与估值走廊日线图">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-semibold text-foreground">股价与 12 个月合理估值走廊</span>
                <span className={`text-xs text-muted-foreground ${numFont}`}>最近 {chartData.length} 个交易日</span>
              </div>
              <ChartContainer
                className="aspect-auto h-72 w-full"
                config={{
                  close: { label: "收盘价", color: "var(--primary)" },
                  low: { label: "正常下限", color: "var(--gain)" },
                  base: { label: "基准价值", color: "var(--foreground)" },
                  high: { label: "正常上限", color: "var(--danger)" },
                }}
              >
                <LineChart accessibilityLayer data={chartData}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="time" minTickGap={36} />
                  <YAxis width={64} domain={["auto", "auto"]} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Line type="linear" dataKey="close" dot={false} stroke="var(--color-close)" strokeWidth={2} isAnimationActive={false} />
                  {displayRange && (["low", "base", "high"] as const).map(key => (
                    <Line key={key} type="stepAfter" dataKey={key} dot={false} stroke={`var(--color-${key})`} strokeDasharray="4 4" isAnimationActive={false} />
                  ))}
                  {displayRange && fair && <ReferenceLine y={fair.base} stroke="var(--border)" strokeDasharray="2 2" />}
                </LineChart>
              </ChartContainer>
            </section>
          )}

          <MacroAnchorsSection model={activeModel} currency={currency} liveMacro={isHistorical ? null : liveMacro} onOpenMacro={onOpenMacro} />
        </div>
      )}

      {!compact && (triggerPanel ?? (triggerStatus ? <TriggerRequirementsPanel status={triggerStatus} /> : null))}

      {modules.map(mod => {
        const headline = trimmed(mod.headline) ?? MODULE_TITLES[mod.id];
        const preview = modulePreview(mod.id, report, activeModel, currency);
        const body = (
          <div className="flex flex-col gap-3">
            {trimmed(mod.lead) && (
              <p className="text-sm text-muted-foreground">
                <CitedText text={mod.lead!} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={setOpenEvidence} />
              </p>
            )}
            {mod.id === "thesis" && (
              <div className="flex flex-col gap-3">
                {trimmed(report.sections.summary) && (
                  <p className="max-w-[75ch] whitespace-pre-line text-sm leading-relaxed text-foreground">
                    <CitedText text={report.sections.summary} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={setOpenEvidence} />
                  </p>
                )}
                {trimmed(report.sections.thesis) && (
                  <details open={mod.presentation === "collapsed"}>
                    <summary className="cursor-pointer py-1 text-xs font-semibold text-foreground">完整投资论点全文</summary>
                    <div className="mt-2 space-y-2.5 text-sm leading-relaxed text-muted-foreground">
                      {report.sections.thesis.split("\n\n").map(p => p.trim()).filter(Boolean).map((para, idx) => (
                        <p key={idx} className="max-w-[75ch]">
                          <CitedText text={para} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={setOpenEvidence} />
                        </p>
                      ))}
                    </div>
                  </details>
                )}
              </div>
            )}
            {mod.id === "expectations_gap" && (
              <ExpectationsGapModule report={report} model={activeModel} currency={currency} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={setOpenEvidence} />
            )}
            {mod.id === "scenarios" && activeModel && (
              <ScenarioInspectorModule report={report} model={activeModel} currency={currency} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={setOpenEvidence} />
            )}
            {mod.id === "triangulation" && activeModel && (
              <TriangulationModule model={activeModel} referencePrice={quote?.price ?? activeModel.range.price} currency={currency} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={setOpenEvidence} />
            )}
            {mod.id === "sensitivity" && activeModel && (
              <SensitivityModule model={activeModel} referencePrice={quote?.price ?? activeModel.range.price} currency={currency} />
            )}
            {mod.id === "valuation_bridge" && activeModel?.valuationBridge && (
              <div className="flex flex-col gap-3">
                <p className={`text-xs text-muted-foreground ${numFont}`}>
                  较前版 {fmtDate(activeModel.valuationBridge.priorResearchAsOf)}（财报期 {activeModel.valuationBridge.priorPeriodEnd}）：
                  {fmtMoney(activeModel.valuationBridge.priorBase, currency)} → {fmtMoney(activeModel.valuationBridge.currentBase, currency)}（{fmtSignedPerShare(activeModel.valuationBridge.totalDelta, currency)}）
                </p>
                <div className="space-y-3">
                  {activeModel.valuationBridge.steps.map(step => (
                    <details key={step.key}>
                      <summary className={`flex cursor-pointer justify-between gap-2 text-xs font-medium ${numFont}`}>
                        <span>{BRIDGE_STEP_LABELS[step.key] ?? step.label}</span>
                        <span style={{ color: step.deltaPerShare > 0.005 ? "var(--gain)" : step.deltaPerShare < -0.005 ? "var(--danger)" : "var(--muted-foreground)" }}>
                          {fmtSignedPerShare(step.deltaPerShare, currency)}
                        </span>
                      </summary>
                      {step.detail && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{step.detail}</p>}
                    </details>
                  ))}
                </div>
              </div>
            )}
            {mod.id === "catalysts_risks" && (
              <div className="flex flex-col gap-4 text-sm">
                {report.sections.catalysts.length > 0 && (
                  <div>
                    <h3 className="text-xs font-semibold text-foreground">核心催化剂</h3>
                    <ul className="mt-1.5 list-disc space-y-1 pl-5">
                      {report.sections.catalysts.map((line, i) => (
                        <li key={i}><CitedText text={line} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={setOpenEvidence} /></li>
                      ))}
                    </ul>
                  </div>
                )}
                {report.redTeamReview && (
                  <div className="text-xs">
                    <div className="flex flex-wrap gap-2">
                      <span className="val-badge" data-tone={report.redTeamReview.revisedAfterReview ? "up" : "neutral"}>
                        {report.redTeamReview.revisedAfterReview ? "已按红队意见修订模型" : "红队复核后维持原假设"}
                      </span>
                      {report.redTeamReview.decisiveCounterEvidence && <span className="val-badge" data-tone="down">存在决定性反方证据</span>}
                    </div>
                    {report.redTeamReview.resolutionSummary && (
                      <p className="mt-2 leading-relaxed text-foreground">
                        <CitedText text={report.redTeamReview.resolutionSummary} trailingIds={report.redTeamReview.counterEvidenceIds} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={setOpenEvidence} />
                      </p>
                    )}
                    {report.redTeamReview.weakestAssumptions.map((w, i) => (
                      <p key={i} className="mt-1.5 text-muted-foreground">
                        <strong>{FACTOR_LABELS[w.factor] ?? w.factor}：</strong>
                        <CitedText text={w.why} trailingIds={w.evidenceIds} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={setOpenEvidence} />
                      </p>
                    ))}
                  </div>
                )}
                {report.sections.counterEvidence.length > 0 && (
                  <div>
                    <h3 className="text-xs font-semibold text-foreground">关键反方证据</h3>
                    <ul className="mt-1.5 list-disc space-y-1 pl-5 text-muted-foreground">
                      {report.sections.counterEvidence.map((line, i) => (
                        <li key={i}><CitedText text={line} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={setOpenEvidence} /></li>
                      ))}
                    </ul>
                  </div>
                )}
                {report.sections.nextChecks.length > 0 && (
                  <div>
                    <h3 className="text-xs font-semibold text-foreground">证伪条件与下阶段验证点</h3>
                    <ul className="mt-1.5 list-disc space-y-1 pl-5">
                      {report.sections.nextChecks.map((line, i) => (
                        <li key={i}><CitedText text={line} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={setOpenEvidence} /></li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
            {mod.id === "dimensions_radar" && (
              <DimensionsRadarModule report={report} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={setOpenEvidence} />
            )}
            {mod.id === "postmortem" && report.postmortem && report.postmortem.length > 0 && (
              <div className="val-table-wrap" role="region" aria-label="历史预测复盘校准" tabIndex={0}>
                <Table className={numFont}>
                  <TableHeader><TableRow><TableHead>指标</TableHead><TableHead className="text-right">前版预测</TableHead><TableHead className="text-right">已实现 TTM</TableHead><TableHead className="text-right">偏差</TableHead><TableHead>复盘结论</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {report.postmortem.map((p, idx) => (
                      <TableRow key={idx}>
                        <TableCell>{p.metric}</TableCell>
                        <TableCell className="text-right">{p.metric === "operating_margin" ? fmtPct(p.predicted) : fmtCompactMoney(p.predicted, currency)}</TableCell>
                        <TableCell className="text-right">{p.metric === "operating_margin" ? fmtPct(p.actual) : fmtCompactMoney(p.actual, currency)}</TableCell>
                        <TableCell className="text-right">{fmtSignedPct(p.error)}</TableCell>
                        <TableCell className="whitespace-normal">{p.takeaway}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            {mod.id === "model_notes" && (
              <div className="space-y-2 text-xs leading-relaxed text-muted-foreground">
                {trimmed(report.sections.modelNotes) && (
                  <p className="text-foreground"><CitedText text={report.sections.modelNotes} citationOrder={citationOrder} evidenceMap={evidenceMap} onCite={setOpenEvidence} /></p>
                )}
                {activeModel?.gates?.filter(g => g.status !== "pass").map((g, i) => <p key={i}>风控提示：{g.detail || g.key}</p>)}
                {activeModel?.limitations.map((line, i) => <p key={i}>方法边界：{line}</p>)}
              </div>
            )}
          </div>
        );
        if (mod.presentation === "expanded") {
          return (
            <section key={mod.id} className="flex flex-col gap-3 pt-2">
              <SectionHeading title={headline} emphasis={mod.emphasis} />
              {body}
            </section>
          );
        }
        return (
          <details key={mod.id} className="val-disclosure">
            <summary>
              <span className="val-disclosure-label">{headline}</span>
              {preview && <span className={`val-badge shrink-0 ${numFont}`} data-tone="neutral">{preview}</span>}
            </summary>
            <div className="val-disclosure-body">{body}</div>
          </details>
        );
      })}

      {!compact && versionHistory.length > 0 && (
        <details className="val-disclosure">
          <summary>
            <span className="val-disclosure-label">历史估值版本对比（共 {versionHistory.length}{hasMoreVersions ? "+" : ""} 期）</span>
          </summary>
          <div className="val-disclosure-body flex flex-col gap-2">
            <div className="val-table-wrap" role="region" aria-label="历史估值版本" tabIndex={0}>
              <Table className={numFont}>
                <TableHeader>
                  <TableRow>
                    <TableHead>发布时间</TableHead>
                    <TableHead>下限</TableHead>
                    <TableHead>基准</TableHead>
                    <TableHead>上限</TableHead>
                    <TableHead>压力区间（悲观–乐观）</TableHead>
                    <TableHead>评分 · 结论</TableHead>
                    {onSelectVersion && <TableHead className="text-right">操作</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {versionHistory.map(v => {
                    const isViewing = v.versionId === activeHistoryId;
                    const isCurrent = v.versionId === currentId;
                    return (
                      <TableRow key={v.versionId} data-active={isViewing ? "true" : undefined}>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span>{fmtDateTime(v.generatedAt)}</span>
                            {isCurrent && <span className="val-badge" data-tone="up">当前线上</span>}
                            {v.reportStatus !== "ready" && <span className="val-badge" data-tone="warn">材料不足</span>}
                          </div>
                        </TableCell>
                        <TableCell>{fmtMoney(v.normalRange?.low, currency)}</TableCell>
                        <TableCell className="font-semibold">{fmtMoney(v.normalRange?.base, currency)}</TableCell>
                        <TableCell>{fmtMoney(v.normalRange?.high, currency)}</TableCell>
                        <TableCell>{v.stressRange ? `${fmtMoney(v.stressRange.low, currency)} – ${fmtMoney(v.stressRange.high, currency)}` : "—"}</TableCell>
                        <TableCell>{v.weightedScore != null ? `${v.weightedScore.toFixed(1)} · ` : ""}{VERDICT_BADGE[v.verdict].label}</TableCell>
                        {onSelectVersion && (
                          <TableCell className="text-right">
                            {isViewing ? (
                              <span className="val-badge" data-tone="neutral">查看中</span>
                            ) : (
                              <Button type="button" size="sm" variant="outline" onClick={() => onSelectVersion(v.versionId)}>
                                查看
                              </Button>
                            )}
                          </TableCell>
                        )}
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            {hasMoreVersions && onLoadMoreVersions && (
              <div className="flex justify-start">
                <Button type="button" size="sm" variant="outline" disabled={loadingMoreVersions} onClick={onLoadMoreVersions}>
                  {loadingMoreVersions ? "加载中…" : "加载更多历史版本"}
                </Button>
              </div>
            )}
          </div>
        </details>
      )}

      {!compact && !hideEvidenceList && report.evidence.length > 0 && (
        <details className="val-disclosure">
          <summary><span className="val-disclosure-label">估值证据全量清单（{report.evidence.length} 项）</span></summary>
          <ul className="val-disclosure-body space-y-3">
            {report.evidence.map(e => (
              <li key={e.evidenceId} className="text-sm">
                <div className="flex flex-wrap items-baseline gap-2 font-medium text-foreground">
                  <code className="text-xs text-muted-foreground">[{citationOrder.get(e.evidenceId) ?? e.evidenceId}]</code>
                  {safeHttps(e.url) ? <a href={safeHttps(e.url)} target="_blank" rel="noreferrer" className="underline">{e.title}</a> : <span>{e.title}</span>}
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">{e.excerpt}</p>
              </li>
            ))}
          </ul>
        </details>
      )}

      {children && <AdminDisclosure label="估值管理">{children}</AdminDisclosure>}

      <Dialog open={!!openEvidence} onOpenChange={open => { if (!open) setOpenEvidence(null); }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
          <DialogTitle>{openEvidence?.title}</DialogTitle>
          <p className={muted}>{openEvidence?.publishedAt ?? openEvidence?.fetchedAt ?? ""}</p>
          <p className="whitespace-pre-wrap text-sm leading-relaxed">{openEvidence?.excerpt}</p>
          {safeHttps(openEvidence?.url) && (
            <a className="text-sm underline" href={safeHttps(openEvidence?.url)} target="_blank" rel="noreferrer">查看原文来源</a>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function AppValuation({
  ticker,
  refreshKey = 0,
  liveMacro,
  onUnauthorized,
  onAuthenticated,
  onOpenMacro,
  children,
}: {
  ticker: string;
  refreshKey?: number;
  liveMacro?: MacroStageResponse | null;
  onUnauthorized?: () => void;
  onAuthenticated?: () => void;
  onOpenMacro?: () => void;
  children?: ReactNode;
}) {
  const versionSelectId = useId();
  const [selection, setSelection] = useState<{ ticker: string; versionId: string | null; panel: SplitInspectorPanel | null }>(() => ({
    ticker,
    versionId: initialVersionFromUrl(),
    panel: initialPanelFromUrl(),
  }));
  const [versionsRequestedTicker, setVersionsRequestedTicker] = useState("");
  const pub = usePublicFeed<ValuationResponse>(ticker, `/valuation?${LOCALE_QUERY}`, refreshKey);
  const requestedVersionId = selection.ticker === ticker ? selection.versionId : null;
  const needVersionsFeed = versionsRequestedTicker === ticker
    || Boolean(requestedVersionId && pub?.data && !pub.data.versions.some(v => v.versionId === requestedVersionId));
  const versionsFeed = usePublicFeed<ValuationVersionsListPayload>(ticker, needVersionsFeed ? "/valuation/versions?limit=50" : "", refreshKey);
  const market = usePublicFeed<LiveMarketDaily>(ticker, "/market-daily", refreshKey);
  const fallbackMacroFeed = usePublicFeedCache<MacroStageResponse>(
    liveMacro === undefined ? "/api/business/v1/macro/stage?lang=zh-CN" : "",
    refreshKey,
  );
  const resolvedLiveMacro = liveMacro !== undefined ? liveMacro : (fallbackMacroFeed?.data ?? null);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectedEvidence, setInspectedEvidence] = useState<ValuationEvidence | null>(null);
  const [extraVersions, setExtraVersions] = useState<{ ticker: string; items: ValuationVersionSummary[]; cursor: string | null; loading: boolean }>({
    ticker,
    items: [],
    cursor: null,
    loading: false,
  });
  const [versionRecords, setVersionRecords] = useState<Record<string, ValuationVersionDetailPayload>>({});
  const [versionError, setVersionError] = useState<{ key: string; message: string } | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const topRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPopState = () => {
      setSelection({
        ticker,
        versionId: initialVersionFromUrl(),
        panel: initialPanelFromUrl(),
      });
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [ticker]);

  const val = pub?.data;
  const liveReport = val?.report ?? null;
  const currentVersionId = liveReport?.versionId ?? null;
  const inspectorTab: SplitInspectorPanel = (selection.ticker === ticker ? selection.panel : null) ?? "trace";
  const versions = useMemo(
    () => mergeVersionLists(val?.versions, versionsFeed?.data?.items, extraVersions.ticker === ticker ? extraVersions.items : undefined),
    [val?.versions, versionsFeed?.data?.items, extraVersions, ticker],
  );
  const nextCursor = extraVersions.ticker === ticker
    ? (extraVersions.items.length > 0 ? extraVersions.cursor : versionsFeed?.data?.nextCursor ?? null)
    : (versionsFeed?.data?.nextCursor ?? null);

  const activeSelectionId = requestedVersionId ?? currentVersionId ?? versions[0]?.versionId ?? null;
  const isHistorical = Boolean(activeSelectionId && activeSelectionId !== currentVersionId);
  const cacheKey = isHistorical && activeSelectionId ? `${ticker}:${activeSelectionId}` : "";
  const loadedHistorical = cacheKey ? versionRecords[cacheKey] : undefined;
  const historicalError = cacheKey && versionError?.key === cacheKey ? versionError.message : null;
  const historicalLoading = Boolean(cacheKey && !loadedHistorical && !historicalError);

  useEffect(() => {
    const activePanel = selection.ticker === ticker ? selection.panel : null;
    if (selection.ticker !== ticker) {
      syncValuationRouteUrl(null, null);
      return;
    }
    if (requestedVersionId && currentVersionId && requestedVersionId === currentVersionId) {
      syncValuationRouteUrl(null, activePanel);
    } else if (requestedVersionId) {
      syncValuationRouteUrl(requestedVersionId, activePanel);
    } else {
      syncValuationRouteUrl(null, activePanel);
    }
  }, [ticker, selection.ticker, selection.panel, requestedVersionId, currentVersionId]);

  useEffect(() => {
    if (!cacheKey || !activeSelectionId || loadedHistorical) return;
    const ctrl = new AbortController();
    void fetch(`/api/business/v1/companies/${encodeURIComponent(ticker)}/valuation/versions/${encodeURIComponent(activeSelectionId)}?${LOCALE_QUERY}`, {
      signal: ctrl.signal,
      credentials: "same-origin",
    })
      .then(async res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json() as ValuationVersionDetailPayload;
        if (!data.report) throw new Error("版本内容为空");
        if (!ctrl.signal.aborted) {
          setVersionRecords(prev => ({ ...prev, [cacheKey]: data }));
          setVersionError(cur => cur?.key === cacheKey ? null : cur);
        }
      })
      .catch(err => {
        if (ctrl.signal.aborted) return;
        setVersionError({ key: cacheKey, message: err instanceof Error ? err.message : "读取历史估值版本失败" });
      });
    return () => ctrl.abort();
  }, [ticker, cacheKey, activeSelectionId, loadedHistorical, retryNonce]);

  const selectVersion = (versionId: string | null) => {
    const nextId = versionId && versionId !== currentVersionId ? versionId : null;
    const activePanel = selection.ticker === ticker ? selection.panel : null;
    if (nextId) {
      const targetKey = `${ticker}:${nextId}`;
      setVersionError(cur => cur?.key === targetKey ? null : cur);
    }
    setInspectedEvidence(null);
    setSelection({ ticker, versionId: nextId, panel: activePanel });
    syncValuationRouteUrl(nextId, activePanel, true);
    topRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const handleInspectorTabChange = (next: SplitInspectorPanel) => {
    const activeVersion = requestedVersionId && (!currentVersionId || requestedVersionId !== currentVersionId)
      ? requestedVersionId
      : null;
    setSelection({ ticker, versionId: activeVersion, panel: next });
    syncValuationRouteUrl(activeVersion, next, false);
  };

  async function handleLoadMoreVersions() {
    if (!nextCursor || (extraVersions.ticker === ticker && extraVersions.loading)) return;
    setExtraVersions(prev => ({
      ticker,
      items: prev.ticker === ticker ? prev.items : [],
      cursor: nextCursor,
      loading: true,
    }));
    try {
      const res = await fetch(
        `/api/business/v1/companies/${encodeURIComponent(ticker)}/valuation/versions?limit=50&before=${encodeURIComponent(nextCursor)}`,
        { credentials: "same-origin" },
      );
      if (!res.ok) throw new Error(String(res.status));
      const data = await res.json() as ValuationVersionsListPayload;
      setExtraVersions(prev => ({
        ticker,
        items: mergeVersionLists(prev.ticker === ticker ? prev.items : [], data.items),
        cursor: data.nextCursor,
        loading: false,
      }));
    } catch {
      setExtraVersions(prev => ({ ...prev, ticker, loading: false }));
    }
  }

  const triggerPanel = (
    <LazyTriggerDisclosure
      ticker={ticker}
      refreshKey={refreshKey}
      onUnauthorized={onUnauthorized}
      onAuthenticated={onAuthenticated}
    />
  );
  const displayReport = isHistorical ? (loadedHistorical?.report ?? liveReport) : liveReport;
  const viewingCurrency = displayReport?.currency ?? "USD";
  const hasDisplayOnRecord = Boolean(displayReport && (!isHistorical || displayReport.versionId === activeSelectionId));

  const valuationSources = useMemo<SplitWorkspaceSourceItem[]>(() => {
    if (!displayReport) return [];
    const displayModel = hasDisplayOnRecord && val && !isHistorical
      ? resolvedModelOf(val, displayReport)
      : displayReport.model;
    const displayModules = resolveModules(displayReport, displayModel);
    const order = buildCitationOrder(displayReport, displayModel, displayModules);
    const orderedEvidence = [...displayReport.evidence].sort((a, b) => {
      const oa = order.get(a.evidenceId) ?? Number.MAX_SAFE_INTEGER;
      const ob = order.get(b.evidenceId) ?? Number.MAX_SAFE_INTEGER;
      return oa - ob;
    });
    return orderedEvidence.map(ev => {
      const href = safeHttps(ev.url);
      const host = href ? formatSourceHost(href) : null;
      const citeNum = order.get(ev.evidenceId);
      const kindParts = [
        citeNum ? `[${citeNum}]` : null,
        ev.form && ev.form.toUpperCase() !== ev.kind.toUpperCase() ? ev.form : null,
      ].filter((x): x is string => Boolean(x));
      const published = fmtDate(ev.publishedAt ?? ev.fetchedAt);
      return {
        key: ev.evidenceId,
        form: EVIDENCE_KIND_LABELS[ev.kind] ?? ev.kind,
        kindLabel: kindParts.length > 0 ? kindParts.join(" · ") : null,
        date: published !== "—" ? published : null,
        title: ev.title,
        meta: [ev.path, host].filter((x): x is string => Boolean(x)).join(" · ") || null,
        href,
        onInspect: !href ? () => setInspectedEvidence(ev) : undefined,
      };
    });
  }, [displayReport, hasDisplayOnRecord, val, isHistorical]);

  const selectedVersionValue = activeSelectionId ?? versions[0]?.versionId ?? "";

  const headerVersionControl = versions.length > 1 ? (
    <div className="stream-article-picker">
      <label htmlFor={versionSelectId} className="stream-control-label">版本</label>
      <div className="stream-version-select">
        <Select
          value={selectedVersionValue}
          onValueChange={v => selectVersion(v || null)}
          onOpenChange={open => { if (open) setVersionsRequestedTicker(ticker); }}
        >
          <SelectTrigger id={versionSelectId} aria-label="切换估值报告版本" className="h-8 w-full text-[13px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {activeSelectionId && !versions.some(v => v.versionId === activeSelectionId) && (
              <SelectItem value={activeSelectionId}>指定版本 {activeSelectionId.slice(0, 7)}</SelectItem>
            )}
            {versions.map(v => (
              <SelectItem key={v.versionId} value={v.versionId}>
                {versionOptionText(v, currentVersionId, viewingCurrency)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  ) : displayReport ? (
    <span className="stream-edition-stamp">
      当前线上 · {displayReport.versionId.slice(0, 7)}
    </span>
  ) : null;

  if (!displayReport) {
    if (!pub) return <AdminPageLoading workspace label="正在加载估值" />;

    return (
      <div ref={topRef} className="val-stage">
        {versions.length > 0 && headerVersionControl}
        {triggerPanel}
        <p className={muted} role={pub?.failure || historicalError ? "alert" : "status"}>
          {historicalError
            ? `读取历史估值版本失败：${historicalError}`
            : pub?.failure
              ? "读取估值失败，请刷新重试"
              : historicalLoading
                ? "正在加载历史估值…"
                : val?.availability === "preparing"
                  ? "估值准备中"
                  : "暂无已发布估值"}
        </p>
        {children && <AdminDisclosure label="估值管理" defaultOpen={Boolean(pub)}>{children}</AdminDisclosure>}
      </div>
    );
  }

  return (
    <div ref={topRef} className="min-w-0 flex-1 flex flex-col">
      <ReportSplitWorkspace
        ariaLabel={`${ticker} 估值报告`}
        contextText={`${ticker} · ${fmtDate(displayReport.generatedAt)} · 估值报告 · 财报期 ${displayReport.financialPeriodEnd}`}
        versionControl={headerVersionControl}
        historyNotice={isHistorical && hasDisplayOnRecord && !historicalLoading ? {
          label: `正在查看历史估值 · ${fmtDateTime(displayReport.generatedAt)} · ${displayReport.versionId.slice(0, 7)}`,
          onReturn: () => selectVersion(null),
        } : null}
        inspectorOpen={inspectorOpen}
        onToggleInspector={() => setInspectorOpen(v => !v)}
        inspectorTab={inspectorTab}
        onInspectorTabChange={handleInspectorTabChange}
        benchmarkContent={<BenchmarkPlaceholder scopeLabel="估值" />}
        traceContent={
          <ArticleTracePanel
            embedded
            kind="valuation"
            ticker={ticker}
            articleKey={displayReport.versionId}
            version={displayReport.versionId}
            title={`${ticker} 估值报告`}
            onUnauthorized={onUnauthorized}
          />
        }
        sources={valuationSources}
        sourcesEmptyText="当前估值版本暂无可追溯的数据来源记录。"
      >
        {historicalLoading && (
          <div className="val-banner" data-tone="info" role="status">
            正在读取所选历史版本估值报告…
          </div>
        )}
        {historicalError && (
          <div className="val-banner flex flex-wrap items-center justify-between gap-2" data-tone="warn" role="alert">
            <span>读取所选历史版本失败（{historicalError}）。</span>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setVersionError(null);
                  setRetryNonce(n => n + 1);
                }}
              >
                重试
              </Button>
              {currentVersionId && <Button type="button" size="sm" variant="outline" onClick={() => selectVersion(null)}>返回当前版本</Button>}
            </div>
          </div>
        )}
        <ValuationReportStage
          key={displayReport.versionId}
          report={displayReport}
          val={val}
          market={market?.data}
          liveMacro={resolvedLiveMacro}
          triggerPanel={triggerPanel}
          onOpenMacro={onOpenMacro}
          hideEvidenceList
          inspectedEvidence={inspectedEvidence}
          onInspectEvidence={setInspectedEvidence}
          isHistorical={isHistorical && hasDisplayOnRecord}
          historicalResearchStatus={loadedHistorical?.researchStatus}
          versions={versions}
          currentVersionId={currentVersionId}
          selectedVersionId={activeSelectionId}
          onSelectVersion={id => selectVersion(id)}
          hasMoreVersions={Boolean(nextCursor)}
          loadingMoreVersions={extraVersions.ticker === ticker && extraVersions.loading}
          onLoadMoreVersions={() => void handleLoadMoreVersions()}
        >
          {children}
        </ValuationReportStage>
      </ReportSplitWorkspace>
    </div>
  );
}
