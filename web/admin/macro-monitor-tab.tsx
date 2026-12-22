import { type Dispatch, type SetStateAction } from "react";
import { Switch } from "@/web/shared/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { TabsContent } from "@/web/shared/ui/tabs";
import type {
  MacroAdminSeriesPointsResponse,
  MacroSeriesPointsRange,
  MacroSeriesRow,
  MacroYieldCurvePoint,
} from "@/src/agents/market/macro/contract";
import {
  SeriesSparkline,
  YieldCurveTerminalChart,
  deltaDirectionClass,
  fmtMacroMetric,
  fmtMacroSignedDelta,
  frequencyLabelZh,
} from "./macro-monitor-charts";
import {
  MACRO_CHART_CATEGORIES,
  MACRO_CHART_GROUPS,
  TradingViewMultiChart,
  type MacroChartCategoryId,
  type MacroChartSeriesEntry,
} from "./tradingview-multi-chart";

type CategoryFilterId = "all" | MacroChartCategoryId;
type StatusFilterId = "all" | "error_pending" | "disabled";
type CurveCompareOption = "off" | "1m" | "3m" | "1y";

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

export const CURVE_TENORS: ReadonlyArray<{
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

export const RANGE_OPTIONS: Array<{ id: MacroSeriesPointsRange; label: string }> = [
  { id: "1m", label: "1M" },
  { id: "3m", label: "3M" },
  { id: "1y", label: "1Y" },
  { id: "3y", label: "3Y" },
];


export function MacroMonitorTab({
  pointsData,
  chartRange,
  curveCompare,
  heroMode,
  setHeroMode,
  pinnedGroupId,
  customSeriesIds,
  activePinnedGroup,
  heroChartEntries,
  availableCustomAdd,
  seriesById,
  currentCurvePoints,
  compareCurvePoints,
  compareCurveDate,
  curveCompareByTenor,
  categoryFilter,
  setCategoryFilter,
  statusFilter,
  setStatusFilter,
  filteredGroups,
  filteredTableRows,
  coveredSeriesCount,
  healthCounts,
  latestObservedDate,
  pointsBySeries,
  viewMode,
  setViewMode,
  togglingSeriesId,
  onCurveCompareChange,
  onPinGroup,
  onToggleCustomSeries,
  onToggleSeries,
  onInspectSeries,
}: {
  pointsData: MacroAdminSeriesPointsResponse | null;
  chartRange: MacroSeriesPointsRange;
  curveCompare: CurveCompareOption;
  heroMode: "group" | "custom";
  setHeroMode: Dispatch<SetStateAction<"group" | "custom">>;
  pinnedGroupId: string;
  customSeriesIds: string[];
  activePinnedGroup: (typeof MACRO_CHART_GROUPS)[number];
  heroChartEntries: MacroChartSeriesEntry[];
  availableCustomAdd: MacroSeriesRow[];
  seriesById: Map<string, MacroSeriesRow>;
  currentCurvePoints: MacroYieldCurvePoint[];
  compareCurvePoints: MacroYieldCurvePoint[];
  compareCurveDate: string | null;
  curveCompareByTenor: Map<string, number>;
  categoryFilter: CategoryFilterId;
  setCategoryFilter: Dispatch<SetStateAction<CategoryFilterId>>;
  statusFilter: StatusFilterId;
  setStatusFilter: Dispatch<SetStateAction<StatusFilterId>>;
  filteredGroups: ReadonlyArray<(typeof MACRO_CHART_GROUPS)[number]>;
  filteredTableRows: MacroSeriesRow[];
  coveredSeriesCount: number;
  healthCounts: { total: number; enabled: number; ok: number; errorOrStale: number; disabled: number; byCategory: Record<MacroChartCategoryId, number> };
  latestObservedDate: string | null;
  pointsBySeries: MacroAdminSeriesPointsResponse["pointsBySeries"] | undefined;
  viewMode: "charts" | "table";
  setViewMode: Dispatch<SetStateAction<"charts" | "table">>;
  togglingSeriesId: string | null;
  onCurveCompareChange: (next: CurveCompareOption) => void;
  onPinGroup: (groupId: string) => void;
  onToggleCustomSeries: (seriesId: string) => void;
  onToggleSeries: (seriesId: string, enabled: boolean) => void;
  onInspectSeries: (target: { id: string; title: string }) => void;
}) {
  const handleToggleSeries = onToggleSeries;
  const setInspectSeries = onInspectSeries;
  const handleCurveCompareChange = onCurveCompareChange;
  const handlePinGroup = onPinGroup;
  const handleToggleCustomSeries = onToggleCustomSeries;
  return (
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
  );
}
