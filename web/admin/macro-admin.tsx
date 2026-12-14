import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Play, Refresh as RefreshCw, Undo, Warning as AlertTriangle } from "reicon-react";
import { Button } from "@/web/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/web/shared/ui/dialog";
import { Input } from "@/web/shared/ui/input";
import { Switch } from "@/web/shared/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import { Textarea } from "@/web/shared/ui/textarea";
import type {
  MacroAdminSeriesPointsResponse,
  MacroAdminStatusResponse,
  MacroHarnessConfig,
  MacroSeriesPointsRange,
  MacroSeriesRow,
  MacroYieldCurvePoint,
} from "@/src/agents/market/macro/contract";
import type { PublicReportSummary, PublicResearchList } from "@/src/agents/market/shared/contract";
import { adminApi, AdminApiError } from "./admin-api";
import { useOnReturn, usePageActive } from "./admin-page";
import {
  SeriesSparkline,
  YieldCurveTerminalChart,
  deltaDirectionClass,
  fmtMacroMetric,
  fmtMacroSignedDelta,
  frequencyLabelZh,
} from "./macro-monitor-charts";
import { MacroSeriesDialog } from "./macro-stage";
import { fmtDateTime, ResearchReportDialog } from "./market-research-common";
import {
  MACRO_CHART_CATEGORIES,
  MACRO_CHART_GROUPS,
  TradingViewMultiChart,
  type MacroChartCategoryId,
  type MacroChartSeriesEntry,
} from "./tradingview-multi-chart";
import "./macro-terminal.css";

type MacroPublicRunRow = {
  run_id: string;
  report_id: string;
  state: string;
  result_version: string | null;
  error: string | null;
  calls_reserved: number;
  max_calls: number;
  updated_at: string;
};

type CategoryFilterId = "all" | MacroChartCategoryId;
type StatusFilterId = "all" | "error_pending" | "disabled";
type CurveCompareOption = "off" | "1m" | "3m" | "1y";

const DECIMAL_INPUT_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const PARTIAL_DECIMAL_RE = /^[+-]?\.?$/;

function parseDecimalInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!DECIMAL_INPUT_RE.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return Object.is(parsed, -0) ? 0 : parsed;
}

function SignedNumberInput({
  value,
  onValueChange,
  min,
  max,
  revision = 0,
}: {
  value: number;
  onValueChange: (next: number) => void;
  min?: number;
  max?: number;
  revision?: number;
}) {
  const [draft, setDraft] = useState<{ text: string; syncedValue: number; revision: number } | null>(null);
  const activeDraft = draft && draft.revision === revision && Object.is(draft.syncedValue, value) ? draft : null;
  const displayValue = activeDraft ? activeDraft.text : String(value);

  const parsedDisplay = parseDecimalInput(displayValue);
  const isOutOfRange =
    parsedDisplay !== null
    && ((min !== undefined && parsedDisplay < min) || (max !== undefined && parsedDisplay > max));
  const isInvalid = activeDraft !== null
    ? (!PARTIAL_DECIMAL_RE.test(activeDraft.text.trim()) && parsedDisplay === null) || isOutOfRange
    : isOutOfRange;

  return (
    <Input
      type="text"
      inputMode="decimal"
      aria-invalid={isInvalid || undefined}
      value={displayValue}
      onKeyDown={e => {
        if (e.key === "Escape" && activeDraft !== null) {
          e.preventDefault();
          setDraft(null);
        }
      }}
      onBlur={() => {
        if (activeDraft !== null) {
          const parsed = parseDecimalInput(activeDraft.text);
          if (parsed !== null && !Object.is(parsed, value)) {
            onValueChange(parsed);
          }
          setDraft(null);
        }
      }}
      onChange={e => {
        const nextRaw = e.target.value;
        const parsed = parseDecimalInput(nextRaw);
        if (parsed !== null) {
          setDraft({ text: nextRaw, syncedValue: parsed, revision });
          if (!Object.is(parsed, value)) onValueChange(parsed);
        } else {
          setDraft({ text: nextRaw, syncedValue: value, revision });
        }
      }}
    />
  );
}

const RESEARCH_RUN_STATE: Record<string, { label: string; badge: string }> = {
  queued: { label: "排队中", badge: "processing" },
  running: { label: "运行中", badge: "processing" },
  waiting: { label: "等待中", badge: "processing" },
  succeeded: { label: "已完成", badge: "reviewed" },
  completed: { label: "已完成", badge: "reviewed" },
  published: { label: "已发布", badge: "reviewed" },
  failed: { label: "失败", badge: "failed" },
  review_failed: { label: "复核未通过", badge: "failed" },
  stopped: { label: "已停止", badge: "" },
};

const MACRO_FRESHNESS_LABEL: Record<string, { label: string; badge: string }> = {
  valid: { label: "有效", badge: "reviewed" },
  updating: { label: "更新中", badge: "processing" },
  review_required: { label: "待复核", badge: "caution" },
  stale: { label: "已过期", badge: "caution" },
  unavailable: { label: "不可用", badge: "failed" },
};

const HERO_FAVORITE_GROUPS = [
  { id: "ust_yields", label: "美债全期限 3M–30Y" },
  { id: "ust_spreads", label: "美债期限利差" },
  { id: "usd_liquidity_plumbing", label: "美元流动性管道" },
  { id: "global_g3_liquidity", label: "全球 G3 流动性" },
  { id: "global_sovereign_10y", label: "全球 10Y 利差" },
  { id: "credit_oas_erp", label: "信用利差 & ERP" },
] as const;

const BENCHMARK_TAPE: ReadonlyArray<{ ticker: string; seriesId: string }> = [
  { ticker: "UST 2Y", seriesId: "macro_us_ust_2y" },
  { ticker: "UST 10Y", seriesId: "macro_us_ust_10y" },
  { ticker: "UST 30Y", seriesId: "macro_us_ust_30y" },
  { ticker: "10Y-2Y", seriesId: "macro_us_curve_10y_2y" },
  { ticker: "10Y-3M", seriesId: "macro_us_curve_10y_3m" },
  { ticker: "TIPS 10Y", seriesId: "macro_us_tips_10y_real" },
  { ticker: "EFFR", seriesId: "macro_policy_effr" },
  { ticker: "SOFR", seriesId: "macro_policy_sofr" },
  { ticker: "HY OAS", seriesId: "macro_us_hy_oas" },
  { ticker: "TGA", seriesId: "macro_liq_tga_balance" },
  { ticker: "ON RRP", seriesId: "macro_liq_on_rrp" },
  { ticker: "NET LIQ", seriesId: "macro_liq_net_liquidity" },
  { ticker: "DXY", seriesId: "macro_fx_broad_usd" },
  { ticker: "VIX", seriesId: "macro_us_vix_proxy" },
];

const CURVE_TENORS: ReadonlyArray<{
  tenor: MacroYieldCurvePoint["tenor"];
  label: string;
  seriesId: string;
}> = [
  { tenor: "3m", label: "3M", seriesId: "macro_us_ust_3m" },
  { tenor: "6m", label: "6M", seriesId: "macro_us_ust_6m" },
  { tenor: "1y", label: "1Y", seriesId: "macro_us_ust_1y" },
  { tenor: "2y", label: "2Y", seriesId: "macro_us_ust_2y" },
  { tenor: "5y", label: "5Y", seriesId: "macro_us_ust_5y" },
  { tenor: "10y", label: "10Y", seriesId: "macro_us_ust_10y" },
  { tenor: "20y", label: "20Y", seriesId: "macro_us_ust_20y" },
  { tenor: "30y", label: "30Y", seriesId: "macro_us_ust_30y" },
];

const CURVE_SPREADS: ReadonlyArray<{ label: string; seriesId: string }> = [
  { label: "10Y-2Y", seriesId: "macro_us_curve_10y_2y" },
  { label: "10Y-3M", seriesId: "macro_us_curve_10y_3m" },
  { label: "30Y-2Y", seriesId: "macro_us_curve_30y_2y" },
  { label: "2Y-3M", seriesId: "macro_us_curve_2y_3m" },
];

const SERIES_STATUS_CODE: Record<MacroSeriesRow["status"], string> = {
  ok: "OK",
  pending: "PENDING",
  stale: "STALE",
  error: "ERR",
};

const RANGE_OPTIONS: Array<{ id: MacroSeriesPointsRange; label: string }> = [
  { id: "1m", label: "1M" },
  { id: "3m", label: "3M" },
  { id: "1y", label: "1Y" },
  { id: "3y", label: "3Y" },
];

const COMPARE_CURVE_DAYS: Record<Exclude<CurveCompareOption, "off">, number> = {
  "1m": 30,
  "3m": 90,
  "1y": 365,
};

function pointOnOrBefore(points: Array<{ date: string; value: number }>, targetIso: string): { date: string; value: number } | null {
  for (let i = points.length - 1; i >= 0; i -= 1) {
    if (points[i]!.date <= targetIso) return points[i]!;
  }
  return points[0] ?? null;
}

export function MacroAdmin({
  onUnauthorized,
  onAuthenticated,
  onMutated,
}: {
  onUnauthorized?: () => void;
  onAuthenticated?: () => void;
  onMutated?: () => void;
}) {
  const activeRef = usePageActive();
  const pointsAbortRef = useRef<AbortController | null>(null);
  const chartRangeRef = useRef<MacroSeriesPointsRange>("1y");
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [activeTab, setActiveTab] = useState<"monitor" | "gate" | "ops">("monitor");
  const [status, setStatus] = useState<MacroAdminStatusResponse | null>(null);
  const [pointsData, setPointsData] = useState<MacroAdminSeriesPointsResponse | null>(null);
  const [pointsError, setPointsError] = useState<string | null>(null);
  const [chartRange, setChartRange] = useState<MacroSeriesPointsRange>("1y");
  const [curveCompare, setCurveCompare] = useState<CurveCompareOption>("1m");

  // Top TradingView Hero Overlay State (defaults to 8-tenor US Treasury Yields)
  const [heroMode, setHeroMode] = useState<"group" | "custom">("group");
  const [pinnedGroupId, setPinnedGroupId] = useState<string>("ust_yields");
  const [customSeriesIds, setCustomSeriesIds] = useState<string[]>([
    "macro_us_ust_2y",
    "macro_us_ust_10y",
    "macro_us_curve_10y_2y",
  ]);

  const [researchRuns, setResearchRuns] = useState<MacroPublicRunRow[]>([]);
  const [researchReports, setResearchReports] = useState<PublicReportSummary[]>([]);
  const [draftConfig, setDraftConfig] = useState<MacroHarnessConfig | null>(null);
  const [configRevision, setConfigRevision] = useState(0);

  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [triggering, setTriggering] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [togglingSeriesId, setTogglingSeriesId] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState("");

  const [categoryFilter, setCategoryFilter] = useState<CategoryFilterId>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilterId>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [viewMode, setViewMode] = useState<"charts" | "table">("charts");

  const [inspectSeries, setInspectSeries] = useState<{ id: string; title: string } | null>(null);
  const [readerTarget, setReaderTarget] = useState<{ reportId: string; version: string; title?: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);
  const [withdrawTarget, setWithdrawTarget] = useState<PublicReportSummary | null>(null);
  const [withdrawReason, setWithdrawReason] = useState("");

  const handleApiError = useCallback((err: unknown) => {
    if (err instanceof AdminApiError && (err.status === 401 || err.status === 403)) {
      onUnauthorized?.();
    }
    setError(err instanceof Error ? err.message : String(err));
  }, [onUnauthorized]);

  const loadPoints = useCallback(async (range: MacroSeriesPointsRange) => {
    pointsAbortRef.current?.abort();
    const ctrl = new AbortController();
    pointsAbortRef.current = ctrl;
    setPointsError(null);
    try {
      const res = await adminApi<MacroAdminSeriesPointsResponse>(
        `macro/series-points?range=${encodeURIComponent(range)}`,
        { signal: ctrl.signal },
      );
      if (!ctrl.signal.aborted) {
        setPointsData(res);
      }
    } catch (err) {
      if (ctrl.signal.aborted) return;
      if (err instanceof AdminApiError && (err.status === 401 || err.status === 403)) {
        onUnauthorized?.();
      }
      setPointsError(err instanceof Error ? err.message : String(err));
    }
  }, [onUnauthorized]);

  const loadStatus = useCallback(async (rangeOverride?: MacroSeriesPointsRange) => {
    const targetRange = rangeOverride ?? chartRangeRef.current;
    setLoading(true);
    setError(null);
    try {
      const [res, runsRes, reportsRes] = await Promise.all([
        adminApi<MacroAdminStatusResponse>("macro/status"),
        adminApi<MacroPublicRunRow[]>("public-research/runs?type=macro&limit=30").catch(() => []),
        adminApi<PublicResearchList>("public-research/reports?type=macro&history=all").catch(() => ({ status: "unavailable" as const, reports: [] })),
        loadPoints(targetRange),
      ]);
      onAuthenticated?.();
      setStatus(res);
      setResearchRuns(runsRes);
      setResearchReports(reportsRes.reports);
      setDraftConfig(res.config);
      setConfigRevision(prev => prev + 1);
    } catch (err) {
      handleApiError(err);
    } finally {
      setLoading(false);
    }
  }, [handleApiError, loadPoints, onAuthenticated]);

  useEffect(() => {
    if (activeRef.current) void loadStatus();
    return () => {
      pointsAbortRef.current?.abort();
    };
  }, [activeRef, loadStatus]);

  useOnReturn(() => {
    void loadStatus();
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName ?? "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;
      event.preventDefault();
      searchInputRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleRangeChange = useCallback((nextRange: MacroSeriesPointsRange) => {
    chartRangeRef.current = nextRange;
    setChartRange(nextRange);
    void loadPoints(nextRange);
  }, [loadPoints]);

  const handleCurveCompareChange = (next: CurveCompareOption) => {
    setCurveCompare(next);
    if (next === "3m" && chartRange === "1m") {
      handleRangeChange("1y");
    } else if (next === "1y" && (chartRange === "1m" || chartRange === "3m")) {
      handleRangeChange("1y");
    }
  };

  const handleToggleCustomSeries = (seriesId: string) => {
    setHeroMode("custom");
    setCustomSeriesIds(prev => {
      if (prev.includes(seriesId)) {
        const next = prev.filter(id => id !== seriesId);
        return next.length > 0 ? next : [seriesId];
      }
      if (prev.length >= 8) {
        return [...prev.slice(1), seriesId];
      }
      return [...prev, seriesId];
    });
  };

  const handlePinGroup = (groupId: string) => {
    setPinnedGroupId(groupId);
    setHeroMode("group");
  };

  const handleSync = async () => {
    setSyncing(true);
    setError(null);
    setBanner(null);
    try {
      const res = await adminApi<{ snapshotId: string; seriesSynced: number; pointsUpserted: number }>("macro/sync", {
        method: "POST",
        body: JSON.stringify({}),
      });
      setBanner(`硬数据同步完成：${res.seriesSynced} 项序列，更新 ${res.pointsUpserted} 条点位，快照 ${res.snapshotId}`);
      await loadStatus();
      onMutated?.();
    } catch (err) {
      handleApiError(err);
    } finally {
      setSyncing(false);
    }
  };

  const handleTriggerRun = async () => {
    setTriggering(true);
    setError(null);
    setBanner(null);
    try {
      const res = await adminApi<{ reportId: string; runId: string }>("macro/trigger-run", {
        method: "POST",
        body: JSON.stringify({ reason: "Admin triggered macro & valuation anchor research", force: true }),
      });
      setBanner(`已触发 Pi 宏观研判任务：${res.reportId} (${res.runId})`);
      await loadStatus();
      onMutated?.();
    } catch (err) {
      handleApiError(err);
    } finally {
      setTriggering(false);
    }
  };

  const handleSaveConfig = async () => {
    if (!draftConfig) return;
    setSavingConfig(true);
    setError(null);
    setBanner(null);
    try {
      await adminApi("macro/harness-config", {
        method: "POST",
        body: JSON.stringify(draftConfig),
      });
      setBanner("已保存数据源与后台配置。");
      await loadStatus();
      onMutated?.();
    } catch (err) {
      handleApiError(err);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleToggleSeries = async (seriesId: string, enabled: boolean) => {
    setError(null);
    setTogglingSeriesId(seriesId);
    const prevSeries = status?.series ?? null;
    setStatus(prev =>
      prev
        ? {
            ...prev,
            series: prev.series.map(item => (item.seriesId === seriesId ? { ...item, enabled } : item)),
          }
        : prev,
    );
    try {
      const res = await adminApi<{ ok: boolean; series?: MacroSeriesRow }>(
        `macro/series/${encodeURIComponent(seriesId)}/toggle`,
        {
          method: "POST",
          body: JSON.stringify({ enabled }),
        },
      );
      if (res.series) {
        const updatedRow = res.series;
        setStatus(prev =>
          prev
            ? {
                ...prev,
                series: prev.series.map(item => (item.seriesId === seriesId ? updatedRow : item)),
              }
            : prev,
        );
      }
      onMutated?.();
    } catch (err) {
      if (prevSeries) {
        setStatus(prev => (prev ? { ...prev, series: prevSeries } : prev));
      }
      handleApiError(err);
    } finally {
      setTogglingSeriesId(null);
    }
  };

  const handleStopResearchRun = async (runId: string) => {
    setActionBusy(`stop:${runId}`);
    setError(null);
    setBanner(null);
    try {
      await adminApi(`public-research/runs/${encodeURIComponent(runId)}/stop`, { method: "POST", body: "{}" });
      setBanner(`已停止宏观研判任务 ${runId}`);
      await loadStatus();
      onMutated?.();
    } catch (err) {
      handleApiError(err);
    } finally {
      setActionBusy("");
    }
  };

  const handleRestoreReport = async (reportId: string, version: string) => {
    setActionBusy(`restore:${reportId}:${version}`);
    setError(null);
    setBanner(null);
    try {
      await adminApi(`public-research/reports/${encodeURIComponent(reportId)}/restore`, {
        method: "POST",
        body: JSON.stringify({ version }),
      });
      setBanner(`已恢复宏观报告 ${reportId} 至版本 ${version.slice(0, 10)}`);
      await loadStatus();
      onMutated?.();
    } catch (err) {
      handleApiError(err);
    } finally {
      setActionBusy("");
    }
  };

  const submitWithdraw = async (event: FormEvent) => {
    event.preventDefault();
    if (!withdrawTarget) return;
    const reason = withdrawReason.trim();
    if (!reason) return;
    setActionBusy(`withdraw:${withdrawTarget.reportId}`);
    setError(null);
    setBanner(null);
    try {
      await adminApi(`public-research/reports/${encodeURIComponent(withdrawTarget.reportId)}/withdraw`, {
        method: "POST",
        body: JSON.stringify({ version: withdrawTarget.version, reason }),
      });
      const label = `${withdrawTarget.reportId} (${withdrawTarget.version.slice(0, 10)})`;
      setWithdrawTarget(null);
      setWithdrawReason("");
      setBanner(`已撤回宏观报告 ${label}`);
      await loadStatus();
      onMutated?.();
    } catch (err) {
      handleApiError(err);
    } finally {
      setActionBusy("");
    }
  };

  const snap = status?.latestSnapshot ?? null;
  const pack = status?.valuationPack ?? null;
  const allSeries = useMemo(() => status?.series ?? [], [status?.series]);
  const seriesById = useMemo(() => new Map(allSeries.map(r => [r.seriesId, r])), [allSeries]);

  const latestObservedDate = useMemo(() => {
    let maxDate: string | null = snap?.asOf ?? null;
    for (const row of allSeries) {
      if (row.latestDate && (!maxDate || row.latestDate > maxDate)) {
        maxDate = row.latestDate;
      }
    }
    return maxDate;
  }, [allSeries, snap?.asOf]);

  const isSeriesErrorOrPending = useCallback((row: MacroSeriesRow) => {
    return row.status === "error" || row.status === "pending" || row.status === "stale" || Boolean(row.lastError);
  }, []);

  const healthCounts = useMemo(() => {
    let enabled = 0;
    let ok = 0;
    let errorOrStale = 0;
    let disabled = 0;
    for (const row of allSeries) {
      if (row.enabled) enabled += 1;
      else disabled += 1;
      if (row.status === "ok" && !row.lastError) ok += 1;
      if (isSeriesErrorOrPending(row)) errorOrStale += 1;
    }
    const byCategory: Record<MacroChartCategoryId, number> = {
      rates: 0,
      liquidity: 0,
      positioning: 0,
      credit_vol: 0,
      growth_inflation: 0,
      fx_commodities: 0,
    };
    for (const g of MACRO_CHART_GROUPS) {
      byCategory[g.category] += 1;
    }
    return {
      total: allSeries.length,
      enabled,
      ok,
      errorOrStale,
      disabled,
      byCategory,
    };
  }, [allSeries, isSeriesErrorOrPending]);

  const packCurve = pack?.discountAnchors.yieldCurve;
  const pointsBySeries = pointsData?.pointsBySeries;

  const {
    currentCurvePoints,
    compareCurvePoints,
    compareCurveDate,
    curveCompareByTenor,
  } = useMemo(() => {
    const packByTenor = new Map((packCurve ?? []).map(p => [p.tenor, p]));
    const currentPts: MacroYieldCurvePoint[] = [];
    for (const spec of CURVE_TENORS) {
      const row = seriesById.get(spec.seriesId);
      const fromRow = row?.latestValue;
      const fromPack = packByTenor.get(spec.tenor)?.yieldPct;
      const val = typeof fromRow === "number" ? fromRow : fromPack;
      if (typeof val === "number" && Number.isFinite(val)) {
        currentPts.push({
          tenor: spec.tenor,
          label: spec.label,
          yieldPct: val,
          decimal: val / 100,
        });
      }
    }

    const compareMap = new Map<string, number>();
    const comparePts: MacroYieldCurvePoint[] = [];
    let resolvedCompareDate: string | null = null;
    if (curveCompare !== "off" && pointsBySeries) {
      const refIso = latestObservedDate ?? new Date().toISOString().slice(0, 10);
      const targetIso = new Date(Date.parse(`${refIso}T00:00:00Z`) - COMPARE_CURVE_DAYS[curveCompare] * 86_400_000)
        .toISOString()
        .slice(0, 10);

      for (const spec of CURVE_TENORS) {
        const pts = pointsBySeries[spec.seriesId] ?? [];
        const matched = pointOnOrBefore(pts, targetIso);
        if (matched) {
          comparePts.push({
            tenor: spec.tenor,
            label: spec.label,
            yieldPct: matched.value,
            decimal: matched.value / 100,
          });
          compareMap.set(spec.tenor, matched.value);
          if (!resolvedCompareDate || matched.date > resolvedCompareDate) {
            resolvedCompareDate = matched.date;
          }
        }
      }
    }

    return {
      currentCurvePoints: currentPts,
      compareCurvePoints: comparePts,
      compareCurveDate: resolvedCompareDate,
      curveCompareByTenor: compareMap,
    };
  }, [packCurve, seriesById, curveCompare, pointsBySeries, latestObservedDate]);

  const activePinnedGroup = useMemo(
    () => MACRO_CHART_GROUPS.find(g => g.id === pinnedGroupId) ?? MACRO_CHART_GROUPS[0]!,
    [pinnedGroupId],
  );

  const heroChartEntries: MacroChartSeriesEntry[] = useMemo(() => {
    if (heroMode === "group") return activePinnedGroup.series;
    return customSeriesIds.map(id => {
      const r = seriesById.get(id);
      return { seriesId: id, shortLabel: r?.sourceSeriesCode ?? id };
    });
  }, [heroMode, activePinnedGroup, customSeriesIds, seriesById]);

  const filteredGroups = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return MACRO_CHART_GROUPS.filter(group => {
      if (categoryFilter !== "all" && group.category !== categoryFilter) return false;
      const rows = group.series.map(s => seriesById.get(s.seriesId)).filter((r): r is MacroSeriesRow => Boolean(r));
      if (statusFilter === "error_pending" && !rows.some(isSeriesErrorOrPending)) return false;
      if (statusFilter === "disabled" && !rows.some(r => !r.enabled)) return false;
      if (query) {
        const groupMatch = `${group.title} ${group.subtitle}`.toLowerCase().includes(query);
        const seriesMatch = rows.some(r =>
          `${r.titleZh} ${r.titleEn} ${r.seriesId} ${r.sourceName} ${r.sourceSeriesCode}`.toLowerCase().includes(query),
        );
        if (!groupMatch && !seriesMatch) return false;
      }
      return true;
    });
  }, [categoryFilter, statusFilter, searchQuery, seriesById, isSeriesErrorOrPending]);

  const filteredTableRows = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const allowedSeriesIds = new Set(filteredGroups.flatMap(g => g.series.map(s => s.seriesId)));
    return allSeries.filter(row => {
      if (!allowedSeriesIds.has(row.seriesId)) return false;
      if (statusFilter === "error_pending" && !isSeriesErrorOrPending(row)) return false;
      if (statusFilter === "disabled" && row.enabled) return false;
      if (query) {
        const hay = `${row.titleZh} ${row.titleEn} ${row.seriesId} ${row.sourceName} ${row.sourceSeriesCode}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [allSeries, filteredGroups, statusFilter, searchQuery, isSeriesErrorOrPending]);

  const coveredSeriesCount = useMemo(
    () => new Set(filteredGroups.flatMap(g => g.series.map(s => s.seriesId))).size,
    [filteredGroups],
  );

  const currentVersionByReport = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of researchReports) {
      if (!map.has(r.reportId)) map.set(r.reportId, r.version);
    }
    return map;
  }, [researchReports]);

  const availableCustomAdd = useMemo(
    () => allSeries.filter(s => !customSeriesIds.includes(s.seriesId)),
    [allSeries, customSeriesIds],
  );

  return (
    <div className="bbg-terminal space-y-4">
      {/* Terminal Command Bar */}
      <header className="bbg-panel flex flex-col gap-3 p-3.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="bbg-mnemonic">MACRO</span>
            <h2 className="text-sm font-semibold text-[var(--bbg-ink)]">
              {MACRO_CHART_GROUPS.length} 类多线原生监控工作台（共 {healthCounts.total || 98} 项 · 8 个上游数据源）
            </h2>
          </div>
          <p className="bbg-mono text-[11px] text-[var(--bbg-muted)]">
            {latestObservedDate
              ? `AS OF ${latestObservedDate} · 启用 ${healthCounts.enabled}/${healthCounts.total} · 正常 ${healthCounts.ok} · 报错/待同步 ${healthCounts.errorOrStale}`
              : "尚无观察点位，请点击「同步数据」拉取全部 8 个原生数据源"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-full sm:w-64">
            <Input
              ref={searchInputRef}
              type="search"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Escape" && searchQuery) {
                  e.preventDefault();
                  setSearchQuery("");
                }
              }}
              placeholder="搜索代码 / 品类 / 数据源 (/)"
              aria-label="搜索宏观监控指标"
              className="bbg-mono h-8 border-[var(--bbg-border)] bg-[var(--bbg-well)] text-xs text-[var(--bbg-ink)]"
            />
          </div>

          <div className="flex items-center gap-1 rounded-[3px] border border-[var(--bbg-border)] bg-[var(--bbg-well)] p-0.5" role="group" aria-label="时间窗口切换">
            {RANGE_OPTIONS.map(opt => (
              <button
                key={opt.id}
                type="button"
                className="bbg-btn bbg-mono border-0"
                data-active={chartRange === opt.id}
                onClick={() => handleRangeChange(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <Button variant="outline" size="sm" onClick={() => void loadStatus()} disabled={loading}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            刷新
          </Button>
          <Button variant="secondary" size="sm" onClick={() => void handleSync()} disabled={syncing}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            {syncing ? "同步中..." : "同步数据"}
          </Button>
        </div>
      </header>

      {error ? (
        <div className="ra-error ra-error-banner" role="alert">
          <AlertTriangle size={16} strokeWidth={1.5} aria-hidden="true" />
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)}>关闭</button>
        </div>
      ) : null}
      {pointsError ? (
        <div className="ra-error ra-error-banner" role="alert">
          <AlertTriangle size={16} strokeWidth={1.5} aria-hidden="true" />
          <span>批量点位加载失败：{pointsError}</span>
          <button type="button" onClick={() => setPointsError(null)}>关闭</button>
        </div>
      ) : null}
      {banner ? (
        <div className="ra-notice" role="status">
          <span>{banner}</span>
          <button type="button" onClick={() => setBanner(null)} aria-label="关闭提示">关闭</button>
        </div>
      ) : null}

      <Tabs value={activeTab} onValueChange={v => setActiveTab(v as "monitor" | "gate" | "ops")}>
        <TabsList className="w-full justify-start overflow-x-auto overflow-y-hidden no-scrollbar sm:w-fit">
          <TabsTrigger value="monitor">数据终端 ({MACRO_CHART_GROUPS.length} 图 · {healthCounts.total} 项)</TabsTrigger>
          <TabsTrigger value="gate">数据源与后台配置</TabsTrigger>
          <TabsTrigger value="ops">同步与研判运维 ({status?.recentRuns.length ?? 0} / {researchRuns.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="monitor" className="space-y-4 pt-2">
          {/* BTMM: Live Macro Benchmark Quote Tape */}
          <section className="space-y-1.5" aria-label="核心基准实时报价带">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="bbg-mnemonic">BTMM</span>
                <span className="text-xs font-medium text-[var(--bbg-muted)]">美债、政策利率、信用与美元流动性基准原生报价（点击打开 GP 详情图）</span>
              </div>
              <span className="bbg-mono text-[11px] text-[var(--bbg-muted)]">{BENCHMARK_TAPE.length} TICKERS</span>
            </div>
            <div className="bbg-tape" tabIndex={0}>
              {BENCHMARK_TAPE.map(item => {
                const row = seriesById.get(item.seriesId);
                return (
                  <button
                    key={item.seriesId}
                    type="button"
                    onClick={() => setInspectSeries({ id: item.seriesId, title: row?.titleZh ?? item.ticker })}
                    className="bbg-tape-item"
                  >
                    <span className="bbg-mono text-[10px] font-semibold text-[var(--bbg-amber)]">{item.ticker}</span>
                    <span className="bbg-mono text-[13px] font-semibold text-[var(--bbg-ink)]">
                      {row ? fmtMacroMetric(row.latestValue, row.unit) : "—"}
                    </span>
                    <span className={`bbg-mono text-[10px] ${deltaDirectionClass(row?.deltaAbs)}`}>
                      {row ? fmtMacroSignedDelta(row.deltaAbs, row.unit) : "—"}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Split Analytical Stage: CRVF Snapshot Curve + TradingView Multi-Line Hero Stage */}
          <section className="grid gap-3 lg:grid-cols-12" aria-label="收益率曲线与 TradingView 多线主工作台">
            {/* CRVF: Cross-Section US Treasury Par Yield Curve & Tenor Matrix */}
            <div className="bbg-panel lg:col-span-5 flex flex-col gap-3 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="bbg-mnemonic">CRVF</span>
                  <h3 className="text-sm font-semibold text-[var(--bbg-ink)]">美债截面收益率曲线 (3M–30Y)</h3>
                </div>
                <div className="flex items-center gap-1" role="group" aria-label="曲线历史对比基准">
                  {([
                    ["off", "单期"],
                    ["1m", "vs 1M"],
                    ["3m", "vs 3M"],
                    ["1y", "vs 1Y"],
                  ] as const).map(([opt, label]) => (
                    <button
                      key={opt}
                      type="button"
                      className="bbg-btn bbg-mono"
                      data-active={curveCompare === opt}
                      onClick={() => handleCurveCompareChange(opt)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <YieldCurveTerminalChart
                currentPoints={currentCurvePoints}
                currentDate={latestObservedDate}
                comparePoints={compareCurvePoints}
                compareLabel={compareCurveDate ? `基准 ${compareCurveDate}` : null}
              />

              {/* Compact 8-Tenor Matrix */}
              <div className="bbg-well min-w-0 overflow-x-auto" tabIndex={0}>
                <Table className="bbg-mono text-[11px]">
                  <TableHeader>
                    <TableRow className="border-[var(--bbg-border)] hover:bg-transparent">
                      <TableHead className="h-7 px-2 text-[var(--bbg-muted)]">期限</TableHead>
                      <TableHead className="h-7 px-2 text-right text-[var(--bbg-muted)]">收益率</TableHead>
                      <TableHead className="h-7 px-2 text-right text-[var(--bbg-muted)]">单期 Δ</TableHead>
                      <TableHead className="h-7 px-2 text-right text-[var(--bbg-muted)]">较基准</TableHead>
                      <TableHead className="h-7 px-2 text-right text-[var(--bbg-muted)]">3Y 分位</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {CURVE_TENORS.map(spec => {
                      const row = seriesById.get(spec.seriesId);
                      const baseVal = curveCompareByTenor.get(spec.tenor);
                      const vsBaseBps =
                        row?.latestValue != null && baseVal != null
                          ? (row.latestValue - baseVal) * 100
                          : null;
                      const deltaBps = row?.deltaAbs != null ? row.deltaAbs * 100 : null;
                      return (
                        <TableRow
                          key={spec.seriesId}
                          className="cursor-pointer border-[var(--bbg-border)]/60 hover:bg-[var(--bbg-panel-elevated)]"
                          onClick={() => setInspectSeries({ id: spec.seriesId, title: row?.titleZh ?? `UST ${spec.label}` })}
                        >
                          <TableCell className="py-1 px-2 font-semibold text-[var(--bbg-amber)]">{spec.label}</TableCell>
                          <TableCell className="py-1 px-2 text-right text-[var(--bbg-ink)]">
                            {row?.latestValue != null ? `${row.latestValue.toFixed(2)}%` : "—"}
                          </TableCell>
                          <TableCell className={`py-1 px-2 text-right ${deltaDirectionClass(deltaBps)}`}>
                            {deltaBps != null ? `${deltaBps > 0 ? "+" : ""}${deltaBps.toFixed(1)}bp` : "—"}
                          </TableCell>
                          <TableCell className={`py-1 px-2 text-right ${deltaDirectionClass(vsBaseBps)}`}>
                            {vsBaseBps != null ? `${vsBaseBps > 0 ? "+" : ""}${vsBaseBps.toFixed(1)}bp` : "—"}
                          </TableCell>
                          <TableCell className="py-1 px-2 text-right text-[var(--bbg-muted)]">
                            {row?.pctRank3y != null ? `${Math.round(row.pctRank3y)}%` : "—"}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>

              {/* Raw Spreads Strip */}
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                {CURVE_SPREADS.map(sp => {
                  const row = seriesById.get(sp.seriesId);
                  const inCustom = heroMode === "custom" && customSeriesIds.includes(sp.seriesId);
                  return (
                    <div
                      key={sp.seriesId}
                      className="bbg-well bbg-mono inline-flex items-center overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() => setInspectSeries({ id: sp.seriesId, title: row?.titleZh ?? `${sp.label} 利差` })}
                        className="px-2 py-1 text-left transition-colors hover:bg-[var(--bbg-panel-elevated)]"
                      >
                        <span className="text-[var(--bbg-muted)]">{sp.label} </span>
                        <span className={`font-semibold ${deltaDirectionClass(row?.latestValue)}`}>
                          {row?.latestValue != null ? `${Math.round(row.latestValue)}bps` : "—"}
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label={inCustom ? `从主图移除 ${sp.label}` : `主图叠加 ${sp.label}`}
                        onClick={() => handleToggleCustomSeries(sp.seriesId)}
                        className="border-l border-[var(--bbg-border)] px-1.5 py-1 text-[var(--bbg-muted)] hover:bg-[var(--bbg-panel-elevated)] hover:text-[var(--bbg-amber)]"
                      >
                        {inCustom ? "✓" : "+"}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right: TradingView Multi-Line Interactive Hero Workbench (Defaults to All 8 US Treasury Maturities) */}
            <div className="lg:col-span-7 min-w-0 flex flex-col gap-2" aria-label="TradingView 主叠加图工作台">
              <div className="bbg-panel flex flex-wrap items-center justify-between gap-2 px-3.5 py-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="bbg-mnemonic mr-1">TV CHART</span>
                  {HERO_FAVORITE_GROUPS.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      className="bbg-btn"
                      data-active={heroMode === "group" && pinnedGroupId === item.id}
                      onClick={() => handlePinGroup(item.id)}
                    >
                      {item.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="bbg-btn"
                    data-active={heroMode === "custom"}
                    onClick={() => setHeroMode("custom")}
                  >
                    自定义叠加 ({customSeriesIds.length})
                  </button>
                </div>

                {availableCustomAdd.length > 0 && (
                  <select
                    aria-label="主图自定义叠加指标"
                    value=""
                    onChange={e => {
                      if (e.target.value) handleToggleCustomSeries(e.target.value);
                    }}
                    className="bbg-mono h-7 max-w-[200px] rounded-[3px] border border-[var(--bbg-border)] bg-[var(--bbg-well)] px-2 text-[11px] text-[var(--bbg-ink)]"
                  >
                    <option value="">+ 自定义叠加指标…</option>
                    {availableCustomAdd.map(s => (
                      <option key={s.seriesId} value={s.seriesId}>
                        {s.sourceSeriesCode} · {s.titleZh}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <TradingViewMultiChart
                groupId={heroMode === "group" ? `hero:${activePinnedGroup.id}` : "hero:custom"}
                title={heroMode === "group" ? activePinnedGroup.title : `自定义多序列叠加 (${customSeriesIds.length}/8)`}
                subtitle={
                  heroMode === "group"
                    ? `${activePinnedGroup.subtitle} · 点击图例隐藏/单看 · 支持拖拽平移与放大重置`
                    : "点击任意品类面板或下表中的「+ 叠加」，自由组合最多 8 条原生曲线对比"
                }
                seriesEntries={heroChartEntries}
                defaultScale={heroMode === "group" ? activePinnedGroup.defaultScale : "pct"}
                seriesById={seriesById}
                pointsBySeries={pointsBySeries ?? {}}
                chartRange={chartRange}
                effectiveRangeBySeries={pointsData?.effectiveRangeBySeries}
                chartHeight={330}
                togglingSeriesId={togglingSeriesId}
                compSeriesIds={customSeriesIds}
                onToggleSeries={handleToggleSeries}
                onToggleCompSeries={handleToggleCustomSeries}
                onInspectSeries={(id, title) => setInspectSeries({ id, title })}
              />
            </div>
          </section>

          {/* Consolidated Category Multi-Line Deck (18 Charts covering all 67 Series) */}
          <section className="space-y-4" aria-label="品类多线图表区">
            <div className="bbg-panel p-3.5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="bbg-mnemonic">ECST · 品类合并视图</span>
                  <h3 className="text-sm font-semibold text-[var(--bbg-ink)]">
                    同类多线原生图表（当前显示 {filteredGroups.length} 图 · {coveredSeriesCount} / {healthCounts.total} 项指标）
                  </h3>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex flex-wrap gap-1" role="group" aria-label="按数据源状态筛选">
                    {([
                      ["all", "全部状态"],
                      ["error_pending", `含报错/待同步 (${healthCounts.errorOrStale})`],
                      ["disabled", `含已停用 (${healthCounts.disabled})`],
                    ] as const).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className="bbg-btn"
                        data-active={statusFilter === id}
                        onClick={() => setStatusFilter(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-0.5 rounded-[3px] border border-[var(--bbg-border)] bg-[var(--bbg-well)] p-0.5">
                    <button
                      type="button"
                      className="bbg-btn border-0"
                      data-active={viewMode === "charts"}
                      onClick={() => setViewMode("charts")}
                    >
                      品类多线图 ({MACRO_CHART_GROUPS.length})
                    </button>
                    <button
                      type="button"
                      className="bbg-btn border-0"
                      data-active={viewMode === "table"}
                      onClick={() => setViewMode("table")}
                    >
                      全量行情表 ({healthCounts.total})
                    </button>
                  </div>
                </div>
              </div>

              {/* Asset-Class Category Filter Pills */}
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="按资产与宏观看板分类筛选">
                <button
                  type="button"
                  className="bbg-btn"
                  data-active={categoryFilter === "all"}
                  onClick={() => setCategoryFilter("all")}
                >
                  全部品类 ({MACRO_CHART_GROUPS.length} 图 · {healthCounts.total} 项)
                </button>
                {MACRO_CHART_CATEGORIES.map(cat => (
                  <button
                    key={cat.id}
                    type="button"
                    className="bbg-btn"
                    data-active={categoryFilter === cat.id}
                    onClick={() => setCategoryFilter(cat.id)}
                  >
                    {cat.label} ({healthCounts.byCategory[cat.id]})
                  </button>
                ))}
              </div>
            </div>

            {viewMode === "charts" ? (
              filteredGroups.length === 0 ? (
                <div className="bbg-panel p-6 text-center text-sm text-[var(--bbg-muted)]">
                  当前筛选条件下无匹配的品类多线图表。
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                    {filteredGroups.slice(0, 4).map(group => (
                      <TradingViewMultiChart
                        key={group.id}
                        groupId={group.id}
                        title={group.title}
                        subtitle={group.subtitle}
                        seriesEntries={group.series}
                        defaultScale={group.defaultScale}
                        seriesById={seriesById}
                        pointsBySeries={pointsBySeries ?? {}}
                        chartRange={chartRange}
                        effectiveRangeBySeries={pointsData?.effectiveRangeBySeries}
                        chartHeight={252}
                        togglingSeriesId={togglingSeriesId}
                        compSeriesIds={customSeriesIds}
                        onToggleSeries={handleToggleSeries}
                        onToggleCompSeries={handleToggleCustomSeries}
                        onInspectSeries={(id, title) => setInspectSeries({ id, title })}
                        onPinToStage={() => handlePinGroup(group.id)}
                        isPinned={heroMode === "group" && pinnedGroupId === group.id}
                      />
                    ))}
                  </div>
                  {filteredGroups.length > 4 && (
                    <div className="bbg-pillar-deferred grid grid-cols-1 gap-4 xl:grid-cols-2">
                      {filteredGroups.slice(4).map(group => (
                        <TradingViewMultiChart
                          key={group.id}
                          groupId={group.id}
                          title={group.title}
                          subtitle={group.subtitle}
                          seriesEntries={group.series}
                          defaultScale={group.defaultScale}
                          seriesById={seriesById}
                          pointsBySeries={pointsBySeries ?? {}}
                          chartRange={chartRange}
                          effectiveRangeBySeries={pointsData?.effectiveRangeBySeries}
                          chartHeight={252}
                          togglingSeriesId={togglingSeriesId}
                          compSeriesIds={customSeriesIds}
                          onToggleSeries={handleToggleSeries}
                          onToggleCompSeries={handleToggleCustomSeries}
                          onInspectSeries={(id, title) => setInspectSeries({ id, title })}
                          onPinToStage={() => handlePinGroup(group.id)}
                          isPinned={heroMode === "group" && pinnedGroupId === group.id}
                        />
                      ))}
                    </div>
                  )}
                </>
              )
            ) : (
              <div className="bbg-panel min-w-0 overflow-x-auto" tabIndex={0}>
                <Table className="bbg-mono text-xs [&_th]:h-8 [&_th]:px-2 [&_td]:px-2 [&_td]:py-1.5">
                  <TableHeader>
                    <TableRow className="border-[var(--bbg-border)] hover:bg-transparent">
                      <TableHead>启用</TableHead>
                      <TableHead>代码 / 指标</TableHead>
                      <TableHead>来源 / 频</TableHead>
                      <TableHead>走势</TableHead>
                      <TableHead className="text-right">最新值</TableHead>
                      <TableHead className="text-right">单期变动</TableHead>
                      <TableHead className="text-right">3Y Z</TableHead>
                      <TableHead className="text-right">3Y 分位</TableHead>
                      <TableHead>更新日期</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead>操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredTableRows.map(row => {
                      const pts = pointsBySeries?.[row.seriesId] ?? [];
                      const inComp = heroMode === "custom" && customSeriesIds.includes(row.seriesId);
                      const statusCode = SERIES_STATUS_CODE[row.status] ?? row.status.toUpperCase();
                      return (
                        <TableRow key={row.seriesId} className="border-[var(--bbg-border)]/70 hover:bg-[var(--bbg-panel-elevated)]">
                          <TableCell>
                            <Switch
                              checked={row.enabled}
                              disabled={togglingSeriesId === row.seriesId}
                              aria-label={`启用 ${row.titleZh}`}
                              onCheckedChange={v => void handleToggleSeries(row.seriesId, v)}
                            />
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold text-[var(--bbg-amber)]">{row.sourceSeriesCode}</span>
                              <span className="font-sans font-medium text-[var(--bbg-ink)]">{row.titleZh}</span>
                            </div>
                            <div className="text-[11px] text-[var(--bbg-muted)]">{row.seriesId}</div>
                          </TableCell>
                          <TableCell className="text-[11px]">
                            <div className="text-[var(--bbg-ink)]">{row.sourceName}</div>
                            <div className="text-[var(--bbg-muted)]">{frequencyLabelZh(row.frequency)}</div>
                          </TableCell>
                          <TableCell>
                            <SeriesSparkline points={pts} title={row.titleZh} />
                          </TableCell>
                          <TableCell className="text-right font-semibold text-[var(--bbg-ink)]">
                            {fmtMacroMetric(row.latestValue, row.unit)}
                          </TableCell>
                          <TableCell className={`text-right ${deltaDirectionClass(row.deltaAbs)}`}>
                            {fmtMacroSignedDelta(row.deltaAbs, row.unit)}
                          </TableCell>
                          <TableCell className="text-right text-[var(--bbg-muted)]">
                            {row.zScore3y != null ? `${row.zScore3y.toFixed(2)}σ` : "—"}
                          </TableCell>
                          <TableCell className="text-right text-[var(--bbg-muted)]">
                            {row.pctRank3y != null ? `${Math.round(row.pctRank3y)}%` : "—"}
                          </TableCell>
                          <TableCell className="text-[11px] text-[var(--bbg-muted)]">{row.latestDate ?? "—"}</TableCell>
                          <TableCell className="text-[11px]">
                            {row.lastError ? (
                              <span className="text-[var(--bbg-down)]">ERR: {row.lastError.slice(0, 28)}</span>
                            ) : (
                              <span className={row.status === "ok" ? "text-[var(--bbg-up)]" : "text-[var(--bbg-muted)]"}>
                                {statusCode}
                              </span>
                            )}
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                className="bbg-btn"
                                data-active={inComp}
                                onClick={() => handleToggleCustomSeries(row.seriesId)}
                              >
                                {inComp ? "已叠加" : "+ 叠加"}
                              </button>
                              <button
                                type="button"
                                className="bbg-btn"
                                onClick={() => setInspectSeries({ id: row.seriesId, title: row.titleZh })}
                              >
                                GP
                              </button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>
        </TabsContent>

        <TabsContent value="gate" className="space-y-4 pt-3">
          <p className="text-xs text-[var(--bbg-muted)]">
            说明：以下参数仅用于后台 Agent 信号评估与估值缓存重要度重算触发，不影响「数据终端」中原始点位和图表的原生展示。
          </p>
          {draftConfig ? (
            <div className="grid gap-8 md:grid-cols-2">
              <div className="space-y-3">
                <h3 className="text-sm font-semibold">调度与冷却</h3>
                <div className="flex items-center justify-between">
                  <span className="text-sm">启用宏观自动同步与调度</span>
                  <Switch
                    checked={draftConfig.enabled}
                    onCheckedChange={v => setDraftConfig(prev => prev ? { ...prev, enabled: v } : prev)}
                  />
                </div>
                <label className="block space-y-1 text-sm">
                  <span>遥测同步间隔（分钟）</span>
                  <SignedNumberInput
                    value={draftConfig.telemetrySyncIntervalMinutes}
                    min={30}
                    max={1440}
                    revision={configRevision}
                    onValueChange={v => setDraftConfig(prev => prev ? { ...prev, telemetrySyncIntervalMinutes: Math.round(v) } : prev)}
                  />
                </label>
                <label className="block space-y-1 text-sm">
                  <span>周度研判周期（小时）</span>
                  <SignedNumberInput
                    value={draftConfig.researchCadenceHours}
                    min={24}
                    max={720}
                    revision={configRevision}
                    onValueChange={v => setDraftConfig(prev => prev ? { ...prev, researchCadenceHours: Math.round(v) } : prev)}
                  />
                </label>
                <label className="block space-y-1 text-sm">
                  <span>最小冷却时间（小时）</span>
                  <SignedNumberInput
                    value={draftConfig.researchCooldownHours}
                    min={24}
                    max={720}
                    revision={configRevision}
                    onValueChange={v => setDraftConfig(prev => prev ? { ...prev, researchCooldownHours: Math.round(v) } : prev)}
                  />
                </label>
              </div>

              <div className="space-y-3">
                <h3 className="text-sm font-semibold">后台重要度阈值</h3>
                <div className="flex items-center justify-between">
                  <span className="text-sm">启用重要度过滤</span>
                  <Switch
                    checked={draftConfig.materialityGate.enabled}
                    onCheckedChange={v => setDraftConfig(prev => prev ? { ...prev, materialityGate: { ...prev.materialityGate, enabled: v } } : prev)}
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1 text-sm">
                    <span>10Y 无风险阈值 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.materialityGate.riskFree10yBps}
                      min={10}
                      max={200}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, materialityGate: { ...prev.materialityGate, riskFree10yBps: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>隐含 ERP 阈值 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.materialityGate.impliedErpBps}
                      min={10}
                      max={200}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, materialityGate: { ...prev.materialityGate, impliedErpBps: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>HY OAS 阈值 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.materialityGate.hyOasBps}
                      min={20}
                      max={500}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, materialityGate: { ...prev.materialityGate, hyOasBps: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>长期名义增长阈值 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.materialityGate.longRunNominalGrowthBps}
                      min={10}
                      max={200}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, materialityGate: { ...prev.materialityGate, longRunNominalGrowthBps: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>10Y-2Y 利差变动阈值 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.materialityGate.curveSlopeBps}
                      min={10}
                      max={150}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, materialityGate: { ...prev.materialityGate, curveSlopeBps: v } } : prev)}
                    />
                  </label>
                  <div className="flex items-center justify-between pt-5">
                    <span className="text-sm">曲线倒挂翻转触发失效</span>
                    <Switch
                      checked={draftConfig.materialityGate.invalidateOnCurveInversionFlip}
                      onCheckedChange={v => setDraftConfig(prev => prev ? { ...prev, materialityGate: { ...prev.materialityGate, invalidateOnCurveInversionFlip: v } } : prev)}
                    />
                  </div>
                </div>
                <h3 className="pt-2 text-sm font-semibold">Agent 后台信号触发阈值</h3>
                <div className="grid grid-cols-3 gap-3">
                  <label className="block space-y-1 text-sm">
                    <span>10Y-2Y 倒挂线 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.curve10y2yInversionBpsThreshold}
                      min={-100}
                      max={50}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, curve10y2yInversionBpsThreshold: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>10Y-3M 倒挂线 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.curve10y3mInversionBpsThreshold}
                      min={-100}
                      max={50}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, curve10y3mInversionBpsThreshold: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>深度倒挂线 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.curveDeepInversionBpsThreshold}
                      min={-200}
                      max={0}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, curveDeepInversionBpsThreshold: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>萨姆规则阈值 (pp)</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.sahmRuleThresholdPp}
                      min={0.2}
                      max={1.5}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, sahmRuleThresholdPp: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>10Y 实际利率预警 (%)</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.realRate10yThresholdPct}
                      min={1}
                      max={5}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, realRate10yThresholdPct: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>核心 PCE 预警 (%)</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.corePceAlertPct}
                      min={2}
                      max={6}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, corePceAlertPct: v } } : prev)}
                    />
                  </label>
                </div>
                <h3 className="pt-2 text-sm font-semibold">流动性与波动异常触发</h3>
                <div className="grid grid-cols-3 gap-3">
                  <label className="block space-y-1 text-sm">
                    <span>净流动性 4W 变化 (Bn)</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.netLiquidity4wChangeBnThreshold}
                      min={20}
                      max={500}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, netLiquidity4wChangeBnThreshold: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>SOFR-IORB 利差 (bps)</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.sofrIorbSpreadBpsThreshold}
                      min={2}
                      max={50}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, sofrIorbSpreadBpsThreshold: v } } : prev)}
                    />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>VIX 期限倒挂比</span>
                    <SignedNumberInput
                      value={draftConfig.anomalyTrigger.vixTermRatioThreshold}
                      min={0.95}
                      max={1.5}
                      revision={configRevision}
                      onValueChange={v => setDraftConfig(prev => prev ? { ...prev, anomalyTrigger: { ...prev.anomalyTrigger, vixTermRatioThreshold: v } } : prev)}
                    />
                  </label>
                </div>
                <h3 className="pt-2 text-sm font-semibold">数据源开关 (8 Providers)</h3>
                <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                  {([
                    ["fredEnabled", "FRED (含 WTI 原油)"],
                    ["nyfedEnabled", "NY Fed (SOFR/ON RRP/PD Repo)"],
                    ["treasuryCurveEnabled", "US Treasury Yields"],
                    ["treasuryFiscalEnabled", "Treasury TGA"],
                    ["ofrEnabled", "OFR FSI & SCOOS"],
                    ["cftcEnabled", "CFTC COT"],
                    ["defillamaEnabled", "DefiLlama 稳定币"],
                    ["yahooFallbackEnabled", "Yahoo 市场指标"],
                  ] as const).map(([key, label]) => (
                    <div key={key} className="flex items-center justify-between">
                      <span>{label}</span>
                      <Switch
                        checked={draftConfig.providers[key]}
                        onCheckedChange={v => setDraftConfig(prev => prev ? { ...prev, providers: { ...prev.providers, [key]: v } } : prev)}
                      />
                    </div>
                  ))}
                </div>
                <Button onClick={() => void handleSaveConfig()} disabled={savingConfig}>
                  {savingConfig ? "保存中..." : "保存配置"}
                </Button>
              </div>
            </div>
          ) : null}
        </TabsContent>

        <TabsContent value="ops" className="space-y-6 pt-3">
          <section className="flex flex-col gap-3" aria-label="宏观硬数据同步记录">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">硬数据同步记录 ({status?.recentRuns.length ?? 0})</h3>
              <Button size="sm" onClick={() => void handleTriggerRun()} disabled={triggering}>
                <Play className="mr-1.5 h-3.5 w-3.5" />
                {triggering ? "启动研究中..." : "手动触发 Pi 宏观研判"}
              </Button>
            </div>
            <div className="min-w-0 overflow-x-auto" tabIndex={0}>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Run ID</TableHead>
                    <TableHead>触发</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead className="text-right">序列/点位</TableHead>
                    <TableHead>快照 / 研判单</TableHead>
                    <TableHead>开始时间</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(status?.recentRuns ?? []).map(run => (
                    <TableRow key={run.runId}>
                      <TableCell className="font-mono text-xs">{run.runId}</TableCell>
                      <TableCell className="text-xs">{run.triggerType}</TableCell>
                      <TableCell className="text-xs">{run.status}{run.error ? ` (${run.error.slice(0, 40)})` : ""}</TableCell>
                      <TableCell className="text-right text-xs tabular-nums">{run.seriesSynced} / {run.pointsUpserted}</TableCell>
                      <TableCell className="font-mono text-xs">
                        {run.snapshotId ?? "--"} {run.scheduledReportId ? `→ ${run.scheduledReportId}` : ""}
                      </TableCell>
                      <TableCell className="text-xs tabular-nums">{fmtDateTime(run.startedAt)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </section>

          <section className="flex flex-col gap-3" aria-label="宏观公开发研判任务">
            <h3 className="text-sm font-semibold">宏观公开发研判任务 ({researchRuns.length})</h3>
            {researchRuns.length === 0 ? (
              <p className="text-sm text-muted-foreground">暂无宏观研判运行记录</p>
            ) : (
              <div className="min-w-0 overflow-x-auto" tabIndex={0}>
                <Table className="min-w-[46rem] tabular-nums">
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">run_id</TableHead>
                      <TableHead scope="col">状态</TableHead>
                      <TableHead scope="col">calls</TableHead>
                      <TableHead scope="col">结果版本</TableHead>
                      <TableHead scope="col">错误</TableHead>
                      <TableHead scope="col">更新时间</TableHead>
                      <TableHead scope="col">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {researchRuns.map(run => {
                      const st = RESEARCH_RUN_STATE[run.state] ?? { label: run.state, badge: "" };
                      const active = run.state === "queued" || run.state === "running";
                      return (
                        <TableRow key={run.run_id}>
                          <TableCell>
                            <div className="flex flex-col">
                              <code className="ra-mono text-xs">{run.run_id}</code>
                              <span className="text-xs text-muted-foreground">{run.report_id}</span>
                            </div>
                          </TableCell>
                          <TableCell><span className="ra-badge" data-status={st.badge}>{st.label}</span></TableCell>
                          <TableCell>{run.calls_reserved} / {run.max_calls}</TableCell>
                          <TableCell>{run.result_version ? <code className="ra-mono text-xs">{run.result_version.slice(0, 12)}</code> : "—"}</TableCell>
                          <TableCell className="max-w-xs">{run.error ? <span className="ra-error break-words text-xs">{run.error}</span> : "—"}</TableCell>
                          <TableCell className="text-xs">{run.updated_at.slice(0, 19).replace("T", " ")}</TableCell>
                          <TableCell>
                            {active ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={Boolean(actionBusy)}
                                onClick={() => void handleStopResearchRun(run.run_id)}
                              >
                                {actionBusy === `stop:${run.run_id}` ? "停止中…" : "停止"}
                              </Button>
                            ) : "—"}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>

          <section className="flex flex-col gap-3" aria-label="宏观历史版本管理">
            <h3 className="text-sm font-semibold">报告版本 ({researchReports.length})</h3>
            {researchReports.length === 0 ? (
              <p className="text-sm text-muted-foreground">暂无已发布宏观研究版本</p>
            ) : (
              <div className="min-w-0 overflow-x-auto" tabIndex={0}>
                <Table className="min-w-[48rem] tabular-nums">
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">报告 ID / 版本</TableHead>
                      <TableHead scope="col">标题</TableHead>
                      <TableHead scope="col">状态</TableHead>
                      <TableHead scope="col">发布时间</TableHead>
                      <TableHead scope="col">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {researchReports.map(report => {
                      const isCurrent = currentVersionByReport.get(report.reportId) === report.version;
                      const fresh = MACRO_FRESHNESS_LABEL[report.freshnessStatus] ?? { label: report.freshnessStatus, badge: "" };
                      return (
                        <TableRow key={`${report.reportId}:${report.version}`}>
                          <TableCell>
                            <div className="flex flex-col">
                              <code className="ra-mono text-xs font-semibold">{report.reportId}</code>
                              <code className="ra-mono text-xs text-muted-foreground">{report.version.slice(0, 12)}</code>
                            </div>
                          </TableCell>
                          <TableCell className="max-w-sm">
                            <span className="line-clamp-2 text-xs text-foreground">{report.title}</span>
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1.5">
                              <span className="ra-badge" data-status={fresh.badge}>{fresh.label}</span>
                              {isCurrent && <span className="ra-badge" data-status="reviewed">当前线上</span>}
                            </div>
                          </TableCell>
                          <TableCell className="text-xs">{report.publishedAt ? report.publishedAt.slice(0, 16).replace("T", " ") : "—"}</TableCell>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => setReaderTarget({ reportId: report.reportId, version: report.version, title: report.title })}
                              >
                                阅读全文
                              </Button>
                              {!isCurrent && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={Boolean(actionBusy)}
                                  onClick={() => void handleRestoreReport(report.reportId, report.version)}
                                >
                                  {actionBusy === `restore:${report.reportId}:${report.version}` ? "恢复中…" : "恢复"}
                                </Button>
                              )}
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={Boolean(actionBusy)}
                                onClick={() => { setWithdrawTarget(report); setWithdrawReason(""); }}
                              >
                                <Undo size={14} strokeWidth={1.5} aria-hidden="true" />
                                撤回
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </section>
        </TabsContent>
      </Tabs>

      <MacroSeriesDialog series={inspectSeries} defaultRange={chartRange} onClose={() => setInspectSeries(null)} />
      <ResearchReportDialog target={readerTarget} onClose={() => setReaderTarget(null)} />

      <Dialog open={Boolean(withdrawTarget)} onOpenChange={open => { if (!open) { setWithdrawTarget(null); setWithdrawReason(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>撤回宏观报告</DialogTitle>
            <DialogDescription>
              {withdrawTarget ? `${withdrawTarget.reportId} · ${withdrawTarget.version.slice(0, 12)}` : ""}
            </DialogDescription>
          </DialogHeader>
          <form className="flex flex-col gap-4" onSubmit={e => void submitWithdraw(e)}>
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              撤回原因
              <Textarea
                rows={3}
                required
                value={withdrawReason}
                onChange={e => setWithdrawReason(e.target.value)}
                placeholder="例如：硬数据口径修正，需重算后重新发布"
              />
            </label>
            <DialogFooter>
              <Button variant="outline" type="button" onClick={() => { setWithdrawTarget(null); setWithdrawReason(""); }}>取消</Button>
              <Button variant="destructive" type="submit" disabled={!withdrawReason.trim() || Boolean(actionBusy)}>
                {actionBusy.startsWith("withdraw:") ? "撤回中…" : "确认撤回"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
