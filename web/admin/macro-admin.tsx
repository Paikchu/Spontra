import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Refresh as RefreshCw, Warning as AlertTriangle } from "reicon-react";
import { Button } from "@/web/shared/ui/button";
import { Input } from "@/web/shared/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import type {
  MacroAdminSeriesPointsResponse,
  MacroAdminStatusResponse,
  MacroSeriesPointsRange,
  MacroSeriesRow,
  MacroYieldCurvePoint,
} from "@/src/foundation/macro/contract";
import { adminApi } from "./admin-api";
import { fmtDateTime, isAdminUnauthorized } from "./admin-utils";
import { MacroSeriesDialog } from "./macro-series-dialog";
import {
  MACRO_CHART_GROUPS,
  type MacroChartCategoryId,
  type MacroChartSeriesEntry,
} from "./tradingview-multi-chart";
import "./macro-terminal.css";

type CategoryFilterId = "all" | MacroChartCategoryId;
type StatusFilterId = "all" | "error_pending" | "disabled";
type CurveCompareOption = "off" | "1m" | "3m" | "1y";

import { CURVE_TENORS, MacroMonitorTab, RANGE_OPTIONS } from "./macro-monitor-tab";
import { MacroOpsTab } from "./macro-ops-tab";

const COMPARE_CURVE_DAYS: Record<Exclude<CurveCompareOption, "off">, number> = {
  "1m": 30,
  "3m": 90,
  "1y": 365,
};

function fetchMacroStatus() {
  return adminApi<MacroAdminStatusResponse>("macro/status");
}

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
  const pointsAbortRef = useRef<AbortController | null>(null);
  const chartRangeRef = useRef<MacroSeriesPointsRange>("1y");
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [activeTab, setActiveTab] = useState<"monitor" | "ops">("monitor");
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

  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [togglingSeriesId, setTogglingSeriesId] = useState<string | null>(null);

  const [categoryFilter, setCategoryFilter] = useState<CategoryFilterId>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilterId>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [viewMode, setViewMode] = useState<"charts" | "table">("charts");

  const [inspectSeries, setInspectSeries] = useState<{ id: string; title: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const handleApiError = useCallback((err: unknown) => {
    if (isAdminUnauthorized(err)) {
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
      if (isAdminUnauthorized(err)) {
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
      const [res] = await Promise.all([
        fetchMacroStatus(),
        loadPoints(targetRange),
      ]);
      onAuthenticated?.();
      setStatus(res);
    } catch (err) {
      handleApiError(err);
    } finally {
      setLoading(false);
    }
  }, [handleApiError, loadPoints, onAuthenticated]);

  useEffect(() => {
    let cancelled = false;
    void Promise.all([fetchMacroStatus(), loadPoints(chartRangeRef.current)])
      .then(([res]) => {
        if (cancelled) return;
        onAuthenticated?.();
        setStatus(res);
        setError(null);
      })
      .catch((err) => {
        if (!cancelled) handleApiError(err);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      pointsAbortRef.current?.abort();
    };
  }, [handleApiError, loadPoints, onAuthenticated]);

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

  const availableCustomAdd = useMemo(
    () => allSeries.filter(s => !customSeriesIds.includes(s.seriesId)),
    [allSeries, customSeriesIds],
  );

const scheduleSummary = useMemo(() => {
    const cfg = status?.config;
    if (!cfg) return null;
    const mins = cfg.telemetrySyncIntervalMinutes;
    const intervalLabel = mins % 60 === 0 ? `${mins / 60} 小时` : `${mins} 分钟`;
    const lastCompleted = status?.recentRuns.find(r => r.status === "completed" && r.completedAt);
    const nextIso = lastCompleted?.completedAt
      ? new Date(Date.parse(lastCompleted.completedAt) + mins * 60_000).toISOString()
      : null;
    const parts = [`定时刷新：${cfg.enabled ? `每 ${intervalLabel}` : "已暂停"}`];
    if (lastCompleted?.completedAt) parts.push(`上次同步 ${fmtDateTime(lastCompleted.completedAt)}`);
    if (cfg.enabled && nextIso) parts.push(`下次预计 ${fmtDateTime(nextIso)}`);
    return parts.join(" · ");
  }, [status?.config, status?.recentRuns]);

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
              ? `AS OF ${latestObservedDate} · 启用 ${healthCounts.enabled}/${healthCounts.total} · 正常 ${healthCounts.ok} · 报错/待同步 ${healthCounts.errorOrStale}${scheduleSummary ? ` · ${scheduleSummary}` : ""}`
              : `尚无观察点位，请点击「同步数据」拉取全部 8 个原生数据源${scheduleSummary ? ` · ${scheduleSummary}` : ""}`}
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

      <Tabs value={activeTab} onValueChange={v => setActiveTab(v as "monitor" | "ops")}>
        <TabsList className="w-full justify-start overflow-x-auto overflow-y-hidden no-scrollbar sm:w-fit">
          <TabsTrigger value="monitor">数据终端 ({MACRO_CHART_GROUPS.length} 图 · {healthCounts.total} 项)</TabsTrigger>
          <TabsTrigger value="ops">同步记录 ({status?.recentRuns.length ?? 0})</TabsTrigger>
        </TabsList>

        <MacroMonitorTab
          pointsData={pointsData}
          chartRange={chartRange}
          curveCompare={curveCompare}
          heroMode={heroMode}
          setHeroMode={setHeroMode}
          pinnedGroupId={pinnedGroupId}
          customSeriesIds={customSeriesIds}
          activePinnedGroup={activePinnedGroup}
          heroChartEntries={heroChartEntries}
          availableCustomAdd={availableCustomAdd}
          seriesById={seriesById}
          currentCurvePoints={currentCurvePoints}
          compareCurvePoints={compareCurvePoints}
          compareCurveDate={compareCurveDate}
          curveCompareByTenor={curveCompareByTenor}
          categoryFilter={categoryFilter}
          setCategoryFilter={setCategoryFilter}
          statusFilter={statusFilter}
          setStatusFilter={setStatusFilter}
          filteredGroups={filteredGroups}
          filteredTableRows={filteredTableRows}
          coveredSeriesCount={coveredSeriesCount}
          healthCounts={healthCounts}
          latestObservedDate={latestObservedDate}
          pointsBySeries={pointsBySeries}
          viewMode={viewMode}
          setViewMode={setViewMode}
          togglingSeriesId={togglingSeriesId}
          onCurveCompareChange={handleCurveCompareChange}
          onPinGroup={handlePinGroup}
          onToggleCustomSeries={handleToggleCustomSeries}
          onToggleSeries={(seriesId, enabled) => void handleToggleSeries(seriesId, enabled)}
          onInspectSeries={setInspectSeries}
        />

        <MacroOpsTab status={status} />
      </Tabs>

      <MacroSeriesDialog series={inspectSeries} onClose={() => setInspectSeries(null)} />
    </div>
  );
}
