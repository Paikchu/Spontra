import { useId, useMemo, useRef, useState } from "react";
import type { MacroSeriesPointsRange, MacroSeriesRow } from "@/src/agents/market/macro/contract";
import { Switch } from "@/web/shared/ui/switch";
import { deltaDirectionClass, fmtMacroMetric, fmtMacroSignedDelta, frequencyShortCode } from "./macro-monitor-charts";
import {
  MACRO_CHART_CATEGORIES,
  MACRO_CHART_GROUPS,
  type MacroChartCategoryId,
  type MacroChartSeriesEntry,
  type TvChartScaleMode,
} from "./macro-chart-groups";

export { MACRO_CHART_CATEGORIES, MACRO_CHART_GROUPS, type MacroChartCategoryId, type MacroChartSeriesEntry };

const TV_LINE_COLORS = [
  "var(--tv-line-1)",
  "var(--tv-line-2)",
  "var(--tv-line-3)",
  "var(--tv-line-4)",
  "var(--tv-line-5)",
  "var(--tv-line-6)",
  "var(--tv-line-7)",
  "var(--tv-line-8)",
] as const;

const SVG_W = 680;
const PAD_LEFT_BASE = 14;
const PAD_LEFT_AXIS = 52;
const PAD_RIGHT = 64;
const PAD_TOP = 14;
const PAD_BOTTOM = 24;

type ZoomSlice = { start: number; end: number };

type ResolvedSeriesLine = {
  entry: MacroChartSeriesEntry;
  row: MacroSeriesRow | null;
  color: string;
  axis: "left" | "right";
  rawValues: Array<number | null>;
  plotValues: Array<number | null>;
  latestRaw: number | null;
  lastValidIdx: number;
};

function fmtAxisTick(value: number, scale: TvChartScaleMode, unit: string): string {
  if (!Number.isFinite(value)) return "";
  if (scale === "pct") return `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;
  if (scale === "zscore") return `${value >= 0 ? "+" : ""}${value.toFixed(1)}σ`;
  if (unit === "%") return `${value.toFixed(2)}%`;
  if (unit === "bps") return `${Math.round(value)}`;
  if (unit === "USD Bn") return Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(2)}T` : `${value.toFixed(0)}B`;
  if (unit === "T EUR") return `€${value.toFixed(2)}T`;
  if (unit === "T JPY") return `¥${value.toFixed(0)}T`;
  if (unit === "contracts") {
    return Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(0)}k` : `${Math.round(value)}`;
  }
  return Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(1)}k` : `${Number(value.toFixed(2))}`;
}

function fmtScaleValue(value: number | null | undefined, scale: TvChartScaleMode, unit: string): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (scale === "pct") return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
  if (scale === "zscore") return `${value >= 0 ? "+" : ""}${value.toFixed(2)}σ`;
  return fmtMacroMetric(value, unit);
}

/** TradingView-style interactive multi-line chart with right/left scales, legend toggling, magnetic crosshair, and pan/zoom. */
export function TradingViewMultiChart({
  groupId,
  title,
  subtitle,
  seriesEntries,
  defaultScale = "raw",
  seriesById,
  pointsBySeries,
  chartRange,
  effectiveRangeBySeries,
  chartHeight = 252,
  togglingSeriesId,
  compSeriesIds,
  onToggleSeries,
  onToggleCompSeries,
  onInspectSeries,
  onPinToStage,
  isPinned = false,
  headerExtra,
}: {
  groupId: string;
  title: string;
  subtitle?: string;
  seriesEntries: ReadonlyArray<MacroChartSeriesEntry>;
  defaultScale?: TvChartScaleMode;
  seriesById: Map<string, MacroSeriesRow>;
  pointsBySeries: Record<string, Array<{ date: string; value: number }>>;
  chartRange: MacroSeriesPointsRange;
  effectiveRangeBySeries?: Record<string, MacroSeriesPointsRange>;
  chartHeight?: number;
  togglingSeriesId?: string | null;
  compSeriesIds?: string[];
  onToggleSeries?: (seriesId: string, enabled: boolean) => void;
  onToggleCompSeries?: (seriesId: string) => void;
  onInspectSeries: (seriesId: string, title: string) => void;
  onPinToStage?: () => void;
  isPinned?: boolean;
  headerExtra?: React.ReactNode;
}) {
  const clipId = useId().replace(/:/g, "_");
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragStateRef = useRef<{ startX: number; initialSlice: ZoomSlice } | null>(null);

  const stateKey = `${groupId}:${chartRange}:${seriesEntries.map(s => s.seriesId).join(",")}`;
  const [localViewState, setLocalViewState] = useState<{
    key: string;
    scale: TvChartScaleMode;
    hiddenIds: string[];
    zoom: ZoomSlice | null;
  } | null>(null);

  const activeState = localViewState && localViewState.key === stateKey ? localViewState : null;
  const scaleMode: TvChartScaleMode = activeState ? activeState.scale : defaultScale;
  const hiddenIds = useMemo(() => new Set(activeState?.hiddenIds ?? []), [activeState?.hiddenIds]);

  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [hoverLegendId, setHoverLegendId] = useState<string | null>(null);

  const setScaleMode = (nextScale: TvChartScaleMode) => {
    setLocalViewState({
      key: stateKey,
      scale: nextScale,
      hiddenIds: activeState?.hiddenIds ?? [],
      zoom: activeState?.zoom ?? null,
    });
  };

  const toggleLineHidden = (seriesId: string) => {
    const cur = activeState?.hiddenIds ?? [];
    const next = cur.includes(seriesId) ? cur.filter(id => id !== seriesId) : [...cur, seriesId];
    setLocalViewState({
      key: stateKey,
      scale: scaleMode,
      hiddenIds: next,
      zoom: activeState?.zoom ?? null,
    });
  };

  const showAllLines = () => {
    setLocalViewState({
      key: stateKey,
      scale: scaleMode,
      hiddenIds: [],
      zoom: activeState?.zoom ?? null,
    });
  };

  // Merge date grid & align observations across all series in this panel
  const aligned = useMemo(() => {
    const dateSet = new Set<string>();
    const rawSeriesList = seriesEntries.map((entry, idx) => {
      const pts = pointsBySeries[entry.seriesId] ?? [];
      for (const p of pts) dateSet.add(p.date);
      return {
        entry,
        row: seriesById.get(entry.seriesId) ?? null,
        pts,
        color: TV_LINE_COLORS[idx % TV_LINE_COLORS.length]!,
      };
    });

    const dates = [...dateSet].sort();
    const ptrs = rawSeriesList.map(() => -1);
    const rawMatrix: Array<Array<number | null>> = rawSeriesList.map(() => []);

    for (const date of dates) {
      rawSeriesList.forEach((s, idx) => {
        if (!s.pts.length) {
          rawMatrix[idx]!.push(null);
          return;
        }
        let ptr = ptrs[idx]!;
        while (ptr + 1 < s.pts.length && s.pts[ptr + 1]!.date <= date) {
          ptr += 1;
        }
        ptrs[idx] = ptr;
        const inSpan = ptr >= 0 && date <= s.pts[s.pts.length - 1]!.date;
        rawMatrix[idx]!.push(inSpan ? s.pts[ptr]!.value : null);
      });
    }

    return { dates, rawSeriesList, rawMatrix };
  }, [seriesEntries, pointsBySeries, seriesById]);

  const totalDates = aligned.dates.length;
  const zoomStart = activeState?.zoom ? Math.max(0, Math.min(activeState.zoom.start, Math.max(0, totalDates - 4))) : 0;
  const zoomEnd = activeState?.zoom ? Math.max(zoomStart + 3, Math.min(activeState.zoom.end, totalDates - 1)) : Math.max(0, totalDates - 1);
  const isZoomed = totalDates > 6 && (zoomStart > 0 || zoomEnd < totalDates - 1);

  const updateZoom = (next: ZoomSlice | null) => {
    setLocalViewState({
      key: stateKey,
      scale: scaleMode,
      hiddenIds: activeState?.hiddenIds ?? [],
      zoom: next,
    });
  };

  const handleZoomIn = () => {
    if (totalDates <= 6) return;
    const curLen = zoomEnd - zoomStart + 1;
    const targetLen = Math.max(6, Math.round(curLen * 0.65));
    const nextStart = Math.max(0, zoomEnd - targetLen + 1);
    updateZoom({ start: nextStart, end: zoomEnd });
  };

  const handleZoomOut = () => {
    if (!isZoomed) return;
    const curLen = zoomEnd - zoomStart + 1;
    const nextStart = Math.max(0, zoomStart - Math.round(curLen * 0.45));
    const nextEnd = Math.min(totalDates - 1, zoomEnd + Math.round(curLen * 0.15));
    if (nextStart === 0 && nextEnd === totalDates - 1) updateZoom(null);
    else updateZoom({ start: nextStart, end: nextEnd });
  };

  // Compute plot coordinates inside the visible [zoomStart..zoomEnd] slice
  const chartGeom = useMemo(() => {
    if (totalDates === 0) return null;
    const visDates = aligned.dates.slice(zoomStart, zoomEnd + 1);
    const nPts = visDates.length;

    const lines: ResolvedSeriesLine[] = aligned.rawSeriesList.map((s, idx) => {
      const slicedRaw = aligned.rawMatrix[idx]!.slice(zoomStart, zoomEnd + 1);
      const validNums = slicedRaw.filter((v): v is number => v !== null && Number.isFinite(v));
      const firstValid = validNums.find(v => Math.abs(v) > 1e-6) ?? validNums[0] ?? null;
      const mean = validNums.length ? validNums.reduce((a, b) => a + b, 0) / validNums.length : 0;
      const variance = validNums.length ? validNums.reduce((a, b) => a + (b - mean) ** 2, 0) / validNums.length : 0;
      const std = Math.sqrt(variance);

      const plotValues = slicedRaw.map(v => {
        if (v === null) return null;
        if (scaleMode === "raw") return v;
        if (scaleMode === "pct") {
          if (firstValid === null || Math.abs(firstValid) < 1e-6) return 0;
          return ((v - firstValid) / Math.abs(firstValid)) * 100;
        }
        return std > 1e-9 ? (v - mean) / std : 0;
      });

      let lastValidIdx = -1;
      for (let i = slicedRaw.length - 1; i >= 0; i -= 1) {
        if (slicedRaw[i] !== null) {
          lastValidIdx = i;
          break;
        }
      }

      return {
        entry: s.entry,
        row: s.row,
        color: s.color,
        axis: scaleMode === "raw" ? (s.entry.axis ?? "right") : "right",
        rawValues: slicedRaw,
        plotValues,
        latestRaw: lastValidIdx >= 0 ? slicedRaw[lastValidIdx]! : (s.row?.latestValue ?? null),
        lastValidIdx,
      };
    });

    const visibleLines = lines.filter(l => !hiddenIds.has(l.entry.seriesId));
    const hasLeftAxis = scaleMode === "raw" && visibleLines.some(l => l.axis === "left") && visibleLines.some(l => l.axis === "right");
    const padLeft = hasLeftAxis ? PAD_LEFT_AXIS : PAD_LEFT_BASE;
    const plotW = SVG_W - padLeft - PAD_RIGHT;
    const svgH = chartHeight;
    const plotH = svgH - PAD_TOP - PAD_BOTTOM;

    const computeDomain = (axisSide: "left" | "right") => {
      const targetLines = hasLeftAxis ? visibleLines.filter(l => l.axis === axisSide) : visibleLines;
      const vals = targetLines.flatMap(l => l.plotValues.filter((v): v is number => v !== null && Number.isFinite(v)));
      if (!vals.length) return { min: 0, max: 1, showZero: false };
      let dMin = Math.min(...vals);
      let dMax = Math.max(...vals);
      const hasBars = targetLines.some(l => l.entry.kind === "bar");
      const crossesZero = (dMin < 0 && dMax > 0) || hasBars || scaleMode === "pct" || scaleMode === "zscore";
      if (hasBars) {
        dMin = Math.min(dMin, 0);
        dMax = Math.max(dMax, 0);
      }
      const span = Math.max(dMax - dMin, Math.abs(dMax) * 0.02, 1e-4);
      const yMin = dMin - span * 0.08;
      const yMax = dMax + span * 0.08;
      return { min: yMin, max: yMax, showZero: crossesZero && yMin <= 0 && yMax >= 0 };
    };

    const rightDomain = computeDomain("right");
    const leftDomain = hasLeftAxis ? computeDomain("left") : rightDomain;

    const xOf = (idx: number) => (nPts <= 1 ? padLeft + plotW / 2 : padLeft + (idx / (nPts - 1)) * plotW);
    const yOf = (val: number, axisSide: "left" | "right") => {
      const dom = axisSide === "left" && hasLeftAxis ? leftDomain : rightDomain;
      return PAD_TOP + (1 - (val - dom.min) / Math.max(dom.max - dom.min, 1e-9)) * plotH;
    };

    const rightUnit = visibleLines.find(l => l.axis === "right")?.row?.unit ?? visibleLines[0]?.row?.unit ?? "";
    const leftUnit = visibleLines.find(l => l.axis === "left")?.row?.unit ?? "";

    const gridFractions = [0, 0.25, 0.5, 0.75, 1];
    const yTicks = gridFractions.map(f => ({
      y: PAD_TOP + f * plotH,
      rightVal: rightDomain.max - f * (rightDomain.max - rightDomain.min),
      leftVal: leftDomain.max - f * (leftDomain.max - leftDomain.min),
    }));

    const xTickIndices = nPts <= 1
      ? [0]
      : [...new Set([0, Math.floor((nPts - 1) * 0.25), Math.floor((nPts - 1) * 0.5), Math.floor((nPts - 1) * 0.75), nPts - 1])];

    return {
      visDates,
      nPts,
      lines,
      visibleLines,
      hasLeftAxis,
      padLeft,
      plotW,
      svgH,
      plotH,
      rightDomain,
      leftDomain,
      rightUnit,
      leftUnit,
      yTicks,
      xTickIndices,
      xOf,
      yOf,
    };
  }, [totalDates, aligned, zoomStart, zoomEnd, scaleMode, hiddenIds, chartHeight]);

  const activeHoverIdx =
    chartGeom && hoverIdx !== null && hoverIdx >= 0 && hoverIdx < chartGeom.nPts
      ? hoverIdx
      : null;

  // Build collision-free right-axis tags for visible right/single-axis lines
  const rightAxisTags = useMemo(() => {
    if (!chartGeom) return [];
    const idxToRead = activeHoverIdx;
    const rawTags = chartGeom.visibleLines
      .filter(l => !chartGeom.hasLeftAxis || l.axis === "right")
      .map(line => {
        const readIdx = idxToRead !== null ? idxToRead : line.lastValidIdx;
        const plotVal = readIdx >= 0 ? line.plotValues[readIdx] : null;
        if (plotVal == null || !Number.isFinite(plotVal)) return null;
        const rawY = chartGeom.yOf(plotVal, line.axis);
        const labelText = fmtAxisTick(plotVal, scaleMode, line.row?.unit ?? "");
        return { seriesId: line.entry.seriesId, color: line.color, y: rawY, labelText };
      })
      .filter((t): t is NonNullable<typeof t> => t !== null)
      .sort((a, b) => a.y - b.y);

    // Separate vertically by >= 14px so stacked tenors stay legible
    const minGap = 14;
    const maxY = chartGeom.svgH - PAD_BOTTOM - 7;
    const adjusted: typeof rawTags = [];
    for (const tag of rawTags) {
      const prev = adjusted[adjusted.length - 1];
      const clampedY = Math.max(PAD_TOP + 7, Math.min(maxY, prev ? Math.max(tag.y, prev.y + minGap) : tag.y));
      adjusted.push({ ...tag, y: clampedY });
    }
    return adjusted;
  }, [chartGeom, activeHoverIdx, scaleMode]);

  const groupRows = useMemo(
    () => seriesEntries.map(e => ({ entry: e, row: seriesById.get(e.seriesId) ?? null })),
    [seriesEntries, seriesById],
  );

  const healthMeta = useMemo(() => {
    let okCount = 0;
    let errCount = 0;
    let disabledCount = 0;
    let latestDate: string | null = null;
    for (const { row } of groupRows) {
      if (!row) continue;
      if (!row.enabled) disabledCount += 1;
      if (row.lastError || row.status === "error") errCount += 1;
      else if (row.status === "ok") okCount += 1;
      if (row.latestDate && (!latestDate || row.latestDate > latestDate)) latestDate = row.latestDate;
    }
    return { okCount, errCount, disabledCount, latestDate };
  }, [groupRows]);

  const barWidth = chartGeom ? Math.max(2, Math.min(9, chartGeom.plotW / Math.max(chartGeom.nPts, 1) - 1)) : 4;
  const hoverX = chartGeom && activeHoverIdx !== null ? chartGeom.xOf(activeHoverIdx) : null;
  const hoverDate = chartGeom && activeHoverIdx !== null ? chartGeom.visDates[activeHoverIdx] : null;

  return (
    <article className="bbg-panel flex flex-col gap-2.5 p-3.5" data-chart-group={groupId}>
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-[14px] font-semibold text-[var(--bbg-ink)]">{title}</h4>
            <span className="bbg-mono text-[11px] text-[var(--bbg-muted)]">
              {seriesEntries.length} 线
              {healthMeta.errCount > 0 && (
                <span className="ml-1.5 text-[var(--bbg-down)]">· ERR {healthMeta.errCount}</span>
              )}
              {healthMeta.disabledCount > 0 && (
                <span className="ml-1.5 text-[var(--bbg-muted)]">· 停用 {healthMeta.disabledCount}</span>
              )}
            </span>
          </div>
          {subtitle && <p className="text-[11px] text-[var(--bbg-muted)]">{subtitle}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {headerExtra}
          {onPinToStage && (
            <button
              type="button"
              className="bbg-btn"
              data-active={isPinned}
              onClick={onPinToStage}
            >
              {isPinned ? "已在主图" : "置顶主图"}
            </button>
          )}
          <div className="flex items-center gap-0.5 rounded-[3px] border border-[var(--bbg-border)] bg-[var(--bbg-well)] p-0.5">
            {([
              ["raw", "原始值"],
              ["pct", "涨跌幅 %"],
              ["zscore", "Z-SCORE"],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="bbg-btn bbg-mono border-0"
                data-active={scaleMode === id}
                onClick={() => setScaleMode(id)}
              >
                {label}
              </button>
            ))}
          </div>
          {totalDates > 8 && (
            <div className="flex items-center gap-0.5">
              <button type="button" className="bbg-btn bbg-mono" aria-label={`放大 ${title}`} onClick={handleZoomIn}>
                +
              </button>
              <button type="button" className="bbg-btn bbg-mono" aria-label={`缩小 ${title}`} disabled={!isZoomed} onClick={handleZoomOut}>
                -
              </button>
              {isZoomed && (
                <button type="button" className="bbg-btn" onClick={() => updateZoom(null)}>
                  重置
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Interactive TradingView Multi-Line Legend */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(chartGeom?.lines ?? seriesEntries.map((entry, idx) => ({
          entry,
          row: seriesById.get(entry.seriesId) ?? null,
          color: TV_LINE_COLORS[idx % TV_LINE_COLORS.length]!,
          plotValues: [],
          rawValues: [],
          latestRaw: seriesById.get(entry.seriesId)?.latestValue ?? null,
          lastValidIdx: -1,
          axis: "right" as const,
        }))).map(line => {
          const isHidden = hiddenIds.has(line.entry.seriesId);
          const readIdx = activeHoverIdx !== null ? activeHoverIdx : line.lastValidIdx;
          const valRaw = readIdx >= 0 ? line.rawValues[readIdx] : line.latestRaw;
          const valPlot = readIdx >= 0 ? line.plotValues[readIdx] : null;
          const displayVal = scaleMode === "raw"
            ? fmtMacroMetric(valRaw, line.row?.unit ?? "")
            : fmtScaleValue(valPlot, scaleMode, line.row?.unit ?? "");
          return (
            <button
              key={line.entry.seriesId}
              type="button"
              data-hidden={isHidden}
              onClick={() => toggleLineHidden(line.entry.seriesId)}
              onMouseEnter={() => setHoverLegendId(line.entry.seriesId)}
              onMouseLeave={() => setHoverLegendId(null)}
              className="tv-legend-chip bbg-mono"
            >
              <span className="inline-block size-2 shrink-0 rounded-[1px]" style={{ backgroundColor: line.color }} />
              <span className="font-medium text-[var(--bbg-ink)]">{line.entry.shortLabel}</span>
              <span className="font-semibold text-[var(--bbg-amber)]">
                {scaleMode === "raw" ? fmtMacroMetric(valRaw, line.row?.unit ?? "") : displayVal}
              </span>
            </button>
          );
        })}
        {hiddenIds.size > 0 && (
          <button type="button" className="bbg-btn" onClick={showAllLines}>
            全显
          </button>
        )}
      </div>

      {/* TradingView SVG Canvas */}
      <div className="bbg-well relative min-w-0 p-1.5">
        {!chartGeom || chartGeom.nPts === 0 ? (
          <div className="flex items-center justify-center text-xs text-[var(--bbg-muted)]" style={{ height: chartHeight }}>
            暂无历史数据点位（同步上游数据源后自动绘制）
          </div>
        ) : (
          <svg
            ref={svgRef}
            viewBox={`0 0 ${SVG_W} ${chartGeom.svgH}`}
            style={{ height: chartHeight }}
            className="w-full select-none touch-pan-y cursor-crosshair"
            role="img"
            aria-label={`${title} 叠加走势图，共 ${chartGeom.nPts} 个观察点`}
            onDoubleClick={() => updateZoom(null)}
            onPointerDown={e => {
              if (!isZoomed) return;
              dragStateRef.current = { startX: e.clientX, initialSlice: { start: zoomStart, end: zoomEnd } };
            }}
            onPointerMove={e => {
              const svgEl = svgRef.current;
              if (!svgEl) return;
              const rect = svgEl.getBoundingClientRect();
              if (rect.width <= 0) return;

              if (dragStateRef.current && isZoomed) {
                const dxPx = e.clientX - dragStateRef.current.startX;
                const span = dragStateRef.current.initialSlice.end - dragStateRef.current.initialSlice.start + 1;
                const plotPx = (chartGeom.plotW / SVG_W) * rect.width;
                const shiftPts = Math.round((-dxPx / Math.max(plotPx, 1)) * span);
                if (shiftPts !== 0) {
                  const clampedStart = Math.max(0, Math.min(totalDates - span, dragStateRef.current.initialSlice.start + shiftPts));
                  updateZoom({ start: clampedStart, end: clampedStart + span - 1 });
                }
                return;
              }

              const relSvgX = ((e.clientX - rect.left) / rect.width) * SVG_W;
              const norm = Math.max(0, Math.min(1, (relSvgX - chartGeom.padLeft) / Math.max(chartGeom.plotW, 1)));
              const nextIdx = Math.round(norm * (chartGeom.nPts - 1));
              setHoverIdx(nextIdx);
            }}
            onPointerUp={() => {
              dragStateRef.current = null;
            }}
            onPointerLeave={() => {
              dragStateRef.current = null;
              setHoverIdx(null);
            }}
          >
            <defs>
              <clipPath id={clipId}>
                <rect x={chartGeom.padLeft} y={PAD_TOP - 2} width={chartGeom.plotW} height={chartGeom.plotH + 4} />
              </clipPath>
            </defs>

            {/* Horizontal Gridlines & Axis Ticks */}
            {chartGeom.yTicks.map((tick, idx) => (
              <g key={idx}>
                <line
                  x1={chartGeom.padLeft}
                  y1={tick.y}
                  x2={SVG_W - PAD_RIGHT}
                  y2={tick.y}
                  stroke="var(--bbg-grid)"
                  strokeWidth="0.8"
                />
                <text
                  x={SVG_W - PAD_RIGHT + 5}
                  y={tick.y + 3.5}
                  fontSize="10"
                  fontFamily="ui-monospace, SF Mono, Menlo, monospace"
                  fill="var(--bbg-muted)"
                >
                  {fmtAxisTick(tick.rightVal, scaleMode, chartGeom.rightUnit)}
                </text>
                {chartGeom.hasLeftAxis && (
                  <text
                    x={chartGeom.padLeft - 5}
                    y={tick.y + 3.5}
                    textAnchor="end"
                    fontSize="10"
                    fontFamily="ui-monospace, SF Mono, Menlo, monospace"
                    fill="var(--bbg-muted)"
                  >
                    {fmtAxisTick(tick.leftVal, scaleMode, chartGeom.leftUnit)}
                  </text>
                )}
              </g>
            ))}

            {/* Neutral Zero Reference Line */}
            {chartGeom.rightDomain.showZero && (
              <line
                x1={chartGeom.padLeft}
                y1={chartGeom.yOf(0, "right")}
                x2={SVG_W - PAD_RIGHT}
                y2={chartGeom.yOf(0, "right")}
                stroke="var(--bbg-border-strong)"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
            )}

            {/* Vertical Date Axis Labels */}
            {chartGeom.xTickIndices.map(idx => {
              const x = chartGeom.xOf(idx);
              const dateStr = chartGeom.visDates[idx] ?? "";
              return (
                <text
                  key={idx}
                  x={x}
                  y={chartGeom.svgH - 6}
                  textAnchor={idx === 0 ? "start" : idx === chartGeom.nPts - 1 ? "end" : "middle"}
                  fontSize="10"
                  fontFamily="ui-monospace, SF Mono, Menlo, monospace"
                  fill="var(--bbg-muted)"
                >
                  {dateStr}
                </text>
              );
            })}

            {/* Plotted Series Lines & Bars */}
            <g clipPath={`url(#${clipId})`}>
              {chartGeom.visibleLines.map(line => {
                const dimmed = hoverLegendId !== null && hoverLegendId !== line.entry.seriesId;
                const opacity = dimmed ? 0.22 : 1;

                if (line.entry.kind === "bar") {
                  const zeroY = chartGeom.yOf(0, line.axis);
                  return (
                    <g key={line.entry.seriesId} opacity={opacity}>
                      {line.plotValues.map((val, idx) => {
                        if (val === null) return null;
                        const y = chartGeom.yOf(val, line.axis);
                        const top = Math.min(y, zeroY);
                        const h = Math.max(1.2, Math.abs(y - zeroY));
                        return (
                          <rect
                            key={idx}
                            x={chartGeom.xOf(idx) - barWidth / 2}
                            y={top}
                            width={barWidth}
                            height={h}
                            rx="0.6"
                            fill={val >= 0 ? "var(--bbg-up)" : "var(--bbg-down)"}
                            fillOpacity={activeHoverIdx === idx ? 0.95 : 0.65}
                          />
                        );
                      })}
                    </g>
                  );
                }

                // Split continuous segments across null boundaries
                const segments: string[] = [];
                let activeCmds: string[] = [];
                line.plotValues.forEach((val, idx) => {
                  if (val === null) {
                    if (activeCmds.length) {
                      segments.push(activeCmds.join(" "));
                      activeCmds = [];
                    }
                    return;
                  }
                  const cmd = `${activeCmds.length === 0 ? "M" : "L"}${chartGeom.xOf(idx).toFixed(1)},${chartGeom.yOf(val, line.axis).toFixed(1)}`;
                  activeCmds.push(cmd);
                });
                if (activeCmds.length) segments.push(activeCmds.join(" "));

                return (
                  <g key={line.entry.seriesId} opacity={opacity}>
                    {segments.map((d, sIdx) => (
                      <path
                        key={sIdx}
                        d={d}
                        fill="none"
                        stroke={line.color}
                        strokeWidth={hoverLegendId === line.entry.seriesId ? "2.4" : "1.75"}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    ))}
                    {chartGeom.nPts === 1 && line.plotValues[0] !== null && (
                      <circle cx={chartGeom.xOf(0)} cy={chartGeom.yOf(line.plotValues[0]!, line.axis)} r="3.5" fill={line.color} />
                    )}
                  </g>
                );
              })}

              {/* Crosshair Lines & Active Dots */}
              {hoverX !== null && activeHoverIdx !== null && (
                <g>
                  <line
                    x1={hoverX}
                    y1={PAD_TOP}
                    x2={hoverX}
                    y2={chartGeom.svgH - PAD_BOTTOM}
                    stroke="var(--bbg-amber)"
                    strokeOpacity="0.65"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                  />
                  {chartGeom.visibleLines.map(line => {
                    const val = line.plotValues[activeHoverIdx];
                    if (val === null || !Number.isFinite(val)) return null;
                    return (
                      <circle
                        key={line.entry.seriesId}
                        cx={hoverX}
                        cy={chartGeom.yOf(val, line.axis)}
                        r="3.2"
                        fill={line.color}
                        stroke="var(--bbg-panel)"
                        strokeWidth="1.2"
                      />
                    );
                  })}
                </g>
              )}
            </g>

            {/* Right-Axis Colored Latest/Hover Price Tags */}
            {rightAxisTags.map(tag => (
              <g key={tag.seriesId}>
                <rect
                  x={SVG_W - PAD_RIGHT + 2}
                  y={tag.y - 6.5}
                  width={PAD_RIGHT - 4}
                  height={13}
                  rx="2"
                  fill={tag.color}
                />
                <text
                  x={SVG_W - PAD_RIGHT + 6}
                  y={tag.y + 3.2}
                  fontSize="9.5"
                  fontWeight="700"
                  fontFamily="ui-monospace, SF Mono, Menlo, monospace"
                  fill="var(--bbg-tag-ink)"
                >
                  {tag.labelText}
                </text>
              </g>
            ))}

            {/* Floating Crosshair X-Axis Date Pill */}
            {hoverX !== null && hoverDate && (
              <g>
                <rect
                  x={Math.max(chartGeom.padLeft, Math.min(SVG_W - PAD_RIGHT - 68, hoverX - 34))}
                  y={chartGeom.svgH - PAD_BOTTOM + 2}
                  width="68"
                  height="16"
                  rx="2"
                  fill="var(--bbg-amber)"
                />
                <text
                  x={Math.max(chartGeom.padLeft + 34, Math.min(SVG_W - PAD_RIGHT - 34, hoverX))}
                  y={chartGeom.svgH - PAD_BOTTOM + 13}
                  textAnchor="middle"
                  fontSize="9.5"
                  fontWeight="700"
                  fontFamily="ui-monospace, SF Mono, Menlo, monospace"
                  fill="#0b0e14"
                >
                  {hoverDate}
                </text>
              </g>
            )}
          </svg>
        )}
      </div>

      {/* Collapsible Series Controls & Audit Drawer */}
      <details className="bbg-well px-2.5 py-1.5 text-xs">
        <summary className="bbg-mono flex cursor-pointer items-center justify-between gap-2 select-none text-[11px] text-[var(--bbg-muted)]">
          <span>
            序列明细与开关 ({groupRows.length} 项) · 正常 {healthMeta.okCount}/{groupRows.length}
            {healthMeta.latestDate ? ` · 最新 ${healthMeta.latestDate}` : ""}
          </span>
          <span className="text-[10px] text-[var(--bbg-amber)]">展开启停 / GP 详情</span>
        </summary>
        <div className="mt-2 overflow-x-auto">
          <table className="bbg-mono w-full text-left text-[11px]">
            <thead>
              <tr className="border-b border-[var(--bbg-border)] text-[var(--bbg-muted)]">
                <th className="py-1 pr-2 font-medium">启用</th>
                <th className="py-1 pr-2 font-medium">代码 / 指标</th>
                <th className="py-1 pr-2 font-medium text-right">最新值</th>
                <th className="py-1 pr-2 font-medium text-right">单期 Δ</th>
                <th className="py-1 pr-2 font-medium text-right">3Y Z / 分位</th>
                <th className="py-1 pr-2 font-medium">日期 · 状态</th>
                <th className="py-1 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {groupRows.map(({ entry, row }, idx) => {
                const color = TV_LINE_COLORS[idx % TV_LINE_COLORS.length]!;
                const inComp = compSeriesIds?.includes(entry.seriesId) ?? false;
                const effectiveRange = effectiveRangeBySeries?.[entry.seriesId];
                const autoWidened = effectiveRange === "3y" && chartRange !== "3y";
                return (
                  <tr key={entry.seriesId} className="border-b border-[var(--bbg-border)]/50 last:border-b-0">
                    <td className="py-1.5 pr-2">
                      {row && onToggleSeries ? (
                        <Switch
                          checked={row.enabled}
                          disabled={togglingSeriesId === row.seriesId}
                          aria-label={`启用 ${row.titleZh}`}
                          onCheckedChange={v => onToggleSeries(row.seriesId, v)}
                        />
                      ) : "—"}
                    </td>
                    <td className="py-1.5 pr-2">
                      <div className="flex items-center gap-1.5">
                        <span className="inline-block size-2 shrink-0 rounded-[1px]" style={{ backgroundColor: color }} />
                        <span className="font-semibold text-[var(--bbg-amber)]">{row?.sourceSeriesCode ?? entry.seriesId}</span>
                        <span className="font-sans text-[var(--bbg-ink)]">{row?.titleZh ?? entry.shortLabel}</span>
                        {row && (
                          <span className="rounded-[2px] border border-[var(--bbg-border)] px-1 text-[9px] text-[var(--bbg-muted)]">
                            {frequencyShortCode(row.frequency)}
                          </span>
                        )}
                        {autoWidened && (
                          <span className="rounded-[2px] border border-[var(--bbg-border)] px-1 text-[9px] text-[var(--bbg-cyan)]">
                            3Y
                          </span>
                        )}
                      </div>
                      {row?.lastError && (
                        <div className="mt-0.5 text-[10px] text-[var(--bbg-down)]">ERR: {row.lastError}</div>
                      )}
                    </td>
                    <td className="py-1.5 pr-2 text-right font-semibold text-[var(--bbg-ink)]">
                      {row ? fmtMacroMetric(row.latestValue, row.unit) : "—"}
                    </td>
                    <td className={`py-1.5 pr-2 text-right ${deltaDirectionClass(row?.deltaAbs)}`}>
                      {row ? fmtMacroSignedDelta(row.deltaAbs, row.unit) : "—"}
                    </td>
                    <td className="py-1.5 pr-2 text-right text-[var(--bbg-muted)]">
                      {row?.zScore3y != null ? `${row.zScore3y.toFixed(2)}σ` : "—"} · {row?.pctRank3y != null ? `${Math.round(row.pctRank3y)}%` : "—"}
                    </td>
                    <td className="py-1.5 pr-2 text-[var(--bbg-muted)]">
                      <span>{row?.latestDate ?? "PENDING"}</span> ·{" "}
                      <span className={row?.lastError || row?.status === "error" ? "text-[var(--bbg-down)]" : row?.status === "ok" ? "text-[var(--bbg-up)]" : ""}>
                        {row ? (row.lastError ? "ERR" : row.status.toUpperCase()) : "—"}
                      </span>
                    </td>
                    <td className="py-1.5 text-right">
                      <div className="inline-flex items-center gap-1">
                        {onToggleCompSeries && (
                          <button
                            type="button"
                            className="bbg-btn"
                            data-active={inComp}
                            onClick={() => onToggleCompSeries(entry.seriesId)}
                          >
                            {inComp ? "已叠加" : "+ 叠加"}
                          </button>
                        )}
                        <button
                          type="button"
                          className="bbg-btn"
                          onClick={() => onInspectSeries(entry.seriesId, row?.titleZh ?? entry.shortLabel)}
                        >
                          GP
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </article>
  );
}
