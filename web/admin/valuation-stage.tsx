import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { Button } from "@/web/shared/ui/button";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/web/shared/ui/chart";
import { Dialog, DialogContent, DialogTitle } from "@/web/shared/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/web/shared/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import type { LiveMarketDaily } from "@/src/foundation/financials/market-daily-contract";
import type {
  ValuationEvidence,
  ValuationModelResult,
  ValuationPublication,
  ValuationResponse,
  ValuationStageLayout,
  ValuationStageModule,
  ValuationStageModuleId,
  ValuationVersionSummary,
} from "@/src/agents/company/valuation/contract";
import type { MacroStageResponse } from "@/src/agents/market/macro/stage/contract";
import type { AiCompanyDetail, ValuationTriggerStatus } from "@/src/api/admin/types/ai-runs-admin";
import { adminApi } from "./admin-api";
import { AdminDisclosure } from "./admin-disclosure";
import { AdminPageLoading } from "./admin-loading";
import {
  fmtDate,
  fmtDateTime,
  fmtMoney,
  isAdminUnauthorized,
  safeHttps,
  syncUrlSearchParams,
  usePopState,
} from "./admin-utils";
import { ArticleTracePanel } from "./article-trace";
import {
  ReportSplitWorkspace,
  formatSourceHost,
  parseInspectorPanel,
  type SplitInspectorPanel,
  type SplitWorkspaceSourceItem,
} from "./report-split-workspace";
import { usePublication } from "./stage-format";
import {
  BRIDGE_STEP_LABELS,
  CONFIDENCE_LABELS,
  CitedText,
  EVENT_LABELS,
  FACTOR_LABELS,
  FALLBACK_COLLAPSED,
  FALLBACK_EXPANDED,
  GUIDE_REASON_LABELS,
  KNOWN_MODULE_IDS,
  MODULE_TITLES,
  SectionHeading,
  TRIGGER_OUTCOME_META,
  VERDICT_BADGE,
  buildCitationOrder,
  buildInspectorCases,
  buildTimeline,
  fmtCompactMoney,
  fmtDuration,
  fmtPct,
  fmtSignedPct,
  fmtSignedPerShare,
  muted,
  numFont,
  resolvedGuideOf,
  resolvedModelOf,
  trimmed,
} from "./valuation/format";
import { MacroAnchorsSection, NormalSpectrumStrip } from "./valuation/macro-anchors";
import {
  DimensionsRadarModule,
  ExpectationsGapModule,
  ScenarioInspectorModule,
  SensitivityModule,
  TriangulationModule,
} from "./valuation/modules";
import "./valuation-stage.css";

function TriggerRequirementsPanel({
  status,
  onCheckFingerprint,
  checkingFingerprint = false,
}: {
  status: ValuationTriggerStatus;
  onCheckFingerprint?: () => void;
  checkingFingerprint?: boolean;
}) {
  const outcome = status.nextAutoOutcome === "ready_to_run" && !status.pendingDueAt
    ? { label: "输入已变化，尚未排队", tone:"neutral" }
    : TRIGGER_OUTCOME_META[status.nextAutoOutcome];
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
      label: "2. 财务数据与财报",
      ok: status.unsettledTasks.length === 0,
      detail: status.unsettledTasks.length > 0 ? `等待中：${status.unsettledTasks.join("、")}` : "目前没有需要等待的财务数据或财报任务",
    },
    {
      label: "3. 方法更新时是否重估",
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
        ? `当前 ${shortFp(status.currentFingerprint)} · 上次评估 ${shortFp(status.publishedFingerprint)}${status.fingerprintChanged ? "（已变更）" : "（一致）"}`
        : `上次评估 ${shortFp(status.publishedFingerprint)} · ${status.fingerprintChanged ? "已排队待重估" : "按需检查实时输入"}`,
    },
  ];
  return (
    <section className="flex flex-col gap-3" aria-label="估值重估触发要求">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold text-foreground">自动估值条件</h3>
          <span className="val-badge" data-tone={outcome.tone}>{outcome.label}</span>
          {onCheckFingerprint && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={checkingFingerprint}
              onClick={onCheckFingerprint}
            >
              {checkingFingerprint ? "检查中…" : "核对最新财务数据"}
            </Button>
          )}
        </div>
        <div className={`flex flex-wrap gap-3 text-xs text-muted-foreground ${numFont}`}>
          <span>版本 {status.methodVersion} / {status.calculatorVersion}</span>
          <span>防抖 {fmtDuration(status.debounceSeconds)} · 最长等待 {fmtDuration(status.maxWaitSeconds)}</span>
        </div>
      </div>
      <p className="text-sm leading-relaxed text-muted-foreground">{status.nextAutoReason}</p>
      {status.financialCheck && <div role="status" className="space-y-1 rounded-lg bg-muted/50 p-3 text-sm leading-relaxed">
        <p>{status.currentPeriodEnd} · {status.financialCheck.missing.length
          ? "核心数据还缺" + status.financialCheck.missing.join("、") + "。"
          : "估值所需的核心财务数据已齐备。"}</p>
        {!!status.financialCheck.supplemental.length && <p>用招股书和季报核对并补齐了{status.financialCheck.supplemental.join("、")}。</p>}
        {!!status.financialCheck.leases.length && <p>{status.financialCheck.leases.join("、")}仍需单独核验。</p>}
        <p className="text-xs text-muted-foreground">本次核对只读取数据，不会重跑估值或改动已发布的报告。</p>
      </div>}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {gates.map(gate => (
          <div key={gate.label}>
            <div className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
              <span className="min-w-0">{gate.label}</span>
              <span className={`${numFont} shrink-0 whitespace-nowrap`}>{gate.ok ? "满足" : "未满足"}</span>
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
        if (isAdminUnauthorized(err)) callbacks.current.onUnauthorized?.();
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
        if (isAdminUnauthorized(err)) callbacks.current.onUnauthorized?.();
        setState(prev => ({ ...prev, key: scopeKey, checking: false, error: err instanceof Error ? err.message : "核对财务数据失败" }));
      });
  };

  const activeState = state.key === scopeKey ? state : null;
  return (
    <details
      className="rounded-lg border border-border/60 px-3 py-2 text-xs text-muted-foreground"
      open={open}
      onToggle={e => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium text-foreground">自动估值条件与最新财务数据</summary>
      <div className="mt-3">
        {!open ? null
          : activeState?.error ? <p className="text-xs text-destructive" role="alert">{activeState.error}</p>
          : activeState?.status ? (
            <TriggerRequirementsPanel
              status={activeState.status}
              onCheckFingerprint={checkLiveFingerprint}
              checkingFingerprint={activeState.checking}
            />
          ) : <p className={muted} role="status">读取估值状态…</p>}
      </div>
    </details>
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
  syncUrlSearchParams({ version: versionId, panel }, push);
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
  return `${fmtDateTime(v.generatedAt)}${currentTag} · ${v.versionId.slice(0, 7)}${baseText}`;
}

export function ValuationReportStage({
  report,
  val,
  market,
  liveMacro,
  triggerPanel,
  onOpenMacro,
  compact = false,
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
  triggerPanel?: ReactNode;
  onOpenMacro?: () => void;
  compact?: boolean;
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

      {!compact && (triggerPanel ?? null)}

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
  const pub = usePublication<ValuationResponse>(ticker, "/valuation", true, refreshKey);
  const requestedVersionId = selection.ticker === ticker ? selection.versionId : null;
  const needVersionsFeed = versionsRequestedTicker === ticker
    || Boolean(requestedVersionId && pub?.data && !pub.data.versions.some(v => v.versionId === requestedVersionId));
  const versionsFeed = usePublication<ValuationVersionsListPayload>(ticker, needVersionsFeed ? "/valuation/versions?limit=50" : null, false, refreshKey);
  const market = usePublication<LiveMarketDaily>(ticker, "/market-daily", false, refreshKey);
  const resolvedLiveMacro = liveMacro ?? null;
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectedEvidence, setInspectedEvidence] = useState<ValuationEvidence | null>(null);
  const [extraVersions, setExtraVersions] = useState<{ ticker: string; items: ValuationVersionSummary[]; cursor: string | null; loading: boolean }>({
    ticker,
    items: [],
    cursor: null,
    loading: false,
  });
  const [retryNonce, setRetryNonce] = useState(0);
  const topRef = useRef<HTMLDivElement>(null);

  usePopState(() => {
    setSelection({
      ticker,
      versionId: initialVersionFromUrl(),
      panel: initialPanelFromUrl(),
    });
  });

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
  const historicalPath = isHistorical && activeSelectionId
    ? `/valuation/versions/${encodeURIComponent(activeSelectionId)}`
    : null;
  const historicalFeed = usePublication<ValuationVersionDetailPayload>(ticker, historicalPath, true, retryNonce);
  const loadedHistorical = historicalFeed?.data?.report ? historicalFeed.data : undefined;
  const historicalError = historicalPath
    ? (historicalFeed?.failure ? "读取历史估值版本失败" : historicalFeed?.data && !historicalFeed.data.report ? "版本内容为空" : null)
    : null;
  const historicalLoading = Boolean(historicalPath && !historicalFeed);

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

  const selectVersion = (versionId: string | null) => {
    const nextId = versionId && versionId !== currentVersionId ? versionId : null;
    const activePanel = selection.ticker === ticker ? selection.panel : null;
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
        traceContent={
          <ArticleTracePanel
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
                onClick={() => setRetryNonce(n => n + 1)}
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
