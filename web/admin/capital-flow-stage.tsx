import { useMemo, useRef, useState, type ReactNode } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { Button } from "@/web/shared/ui/button";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/web/shared/ui/chart";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/web/shared/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import type {
  CapitalFlowRegimeStatus,
  CapitalFlowSeriesDetailResponse,
  CapitalFlowSeriesRange,
  FlowBasis,
} from "@/src/agents/market/capital-flow/contract";
import type {
  CompiledCapitalFlowBlock,
  CompiledCapitalFlowStageResponse,
  CompiledFlowChartBlock,
  CompiledFlowChartSeries,
} from "@/src/agents/market/capital-flow/stage/contract";
import type { PublicReportSummary, PublicResearchList } from "@/src/agents/market/shared/contract";
import { AdminDisclosure } from "./admin-disclosure";
import {
  fmtDate,
  fmtDateTime,
  MarketReportHistoryTable,
  MarketVersionBar,
  reportKey,
  ResearchReportDialog,
  safeHttps,
  useMarketUrlTarget,
  usePublicMarketFeed,
} from "./market-research-common";

const REGIME_TONE: Record<CapitalFlowRegimeStatus, "up" | "down" | "warn" | "neutral"> = {
  risk_on_easing: "up",
  neutral_mixed: "neutral",
  tightening_fragile: "warn",
  deleveraging_stress: "down",
  unavailable: "neutral",
};

const BASIS_LABEL: Record<FlowBasis, string> = {
  liquidity: "流动性",
  hf_leverage: "杠杆口径",
  official_flow: "官方流向",
  positioning: "持仓拥挤度",
  market_proxy: "市场代理",
  corporate_flow: "企业资本流",
  web_intel: "联网情报",
};

const SCORECARD_TONE: Record<string, "up" | "down" | "warn" | "neutral"> = {
  elevated: "warn",
  normal: "up",
  compressed: "neutral",
  missing: "down",
};

const SCORECARD_LABEL: Record<string, string> = {
  elevated: "偏高",
  normal: "正常",
  compressed: "低位",
  missing: "缺失",
};

const EVENT_KIND_LABEL: Record<string, string> = {
  insider_buy: "内部人买入",
  insider_sell: "内部人卖出",
  buyback: "股票回购",
  offering: "增发/融资",
  cross_border: "跨境资本",
};

const SCENARIO_NAME_LABEL: Record<string, string> = {
  downside: "下行情景",
  base: "基准情景",
  upside: "上行情景",
};

const SERIES_COLOR_VAR: Record<NonNullable<CompiledFlowChartSeries["colorToken"]>, string> = {
  primary: "var(--primary)",
  secondary: "var(--chart-2)",
  up: "var(--gain)",
  loss: "var(--danger)",
  muted: "var(--muted-foreground)",
  amber: "var(--caution)",
  violet: "var(--chart-3)",
};

const FLOW_RANGES: readonly CapitalFlowSeriesRange[] = ["1m", "3m", "6m", "1y", "3y", "5y"];

function fmtSigned(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${value.toFixed(digits)}`;
}

export function AppCapitalFlow({
  refreshKey = 0,
  onOpenCompany,
  children,
}: {
  refreshKey?: number;
  onOpenCompany?: (ticker: string) => void;
  children?: ReactNode;
}) {
  const topRef = useRef<HTMLDivElement>(null);
  const [selectedTarget, setSelectedTarget] = useMarketUrlTarget();
  const [drilldown, setDrilldown] = useState<{ seriesId: string; range: CapitalFlowSeriesRange; title?: string } | null>(null);
  const [readerTarget, setReaderTarget] = useState<{ reportId: string; version: string; title?: string } | null>(null);

  const listFeed = usePublicMarketFeed<PublicResearchList>("/api/business/v1/research?type=capital-flow&history=all", refreshKey);
  const reports = useMemo(() => listFeed?.data?.reports ?? [], [listFeed?.data?.reports]);

  const liveStageUrl = "/api/business/v1/capital-flow/stage?lang=zh-CN";
  const stageUrl = selectedTarget
    ? `/api/business/v1/capital-flow/stage?lang=zh-CN&reportId=${encodeURIComponent(selectedTarget.reportId)}&version=${encodeURIComponent(selectedTarget.version)}`
    : liveStageUrl;

  const liveFeed = usePublicMarketFeed<CompiledCapitalFlowStageResponse>(liveStageUrl, refreshKey);
  const selectedFeed = usePublicMarketFeed<CompiledCapitalFlowStageResponse>(selectedTarget ? stageUrl : null, refreshKey);
  const stage = selectedTarget ? (selectedFeed?.data ?? liveFeed?.data) : liveFeed?.data;
  const stageLoading = selectedTarget ? !selectedFeed : !liveFeed;
  const stageFailed = selectedTarget ? Boolean(selectedFeed?.failure) : Boolean(liveFeed?.failure);

  const currentKeySet = useMemo(() => {
    const set = new Set<string>();
    const live = liveFeed?.data;
    if (live?.reportId && live.version) {
      set.add(reportKey({ reportId: live.reportId, version: live.version }));
    } else {
      const seen = new Set<string>();
      for (const r of reports) {
        if (!seen.has(r.reportId)) {
          seen.add(r.reportId);
          set.add(reportKey(r));
        }
      }
    }
    return set;
  }, [liveFeed?.data, reports]);

  const activeReportKey = selectedTarget
    ? reportKey(selectedTarget)
    : stage?.reportId && stage.version
      ? reportKey({ reportId: stage.reportId, version: stage.version })
      : reports[0]
        ? reportKey(reports[0])
        : null;

  const isHistorical = Boolean(selectedTarget && activeReportKey && !currentKeySet.has(activeReportKey));

  function selectReport(next: PublicReportSummary | null) {
    if (!next || currentKeySet.has(reportKey(next))) {
      setSelectedTarget(null);
    } else {
      setSelectedTarget({ reportId: next.reportId, version: next.version });
    }
    topRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div ref={topRef} className="val-stage">
      <MarketVersionBar
        label="资金面研判"
        reports={reports}
        activeKey={activeReportKey}
        currentKeySet={currentKeySet}
        isHistorical={isHistorical}
        onSelect={selectReport}
        onResetCurrent={() => selectReport(null)}
      />

      {selectedTarget && stageLoading && (
        <div className="val-banner" data-tone="info" role="status">
          正在读取所选历史资金面舞台…
        </div>
      )}

      {isHistorical && stage && !stageLoading && (
        <div className="val-banner flex flex-wrap items-center justify-between gap-2" data-tone="info" role="status">
          <span>
            当前正查看历史资金面研判（截至 {fmtDate(stage.asOf)} · {stage.regime.headline}）。
          </span>
          <Button type="button" size="sm" variant="outline" onClick={() => selectReport(null)}>
            切换回当前线上版本
          </Button>
        </div>
      )}

      {!stage && stageFailed && (
        <p className="text-sm text-destructive" role="alert">读取资金面线上舞台失败，请刷新重试。</p>
      )}
      {!stage && !stageFailed && (
        <p className="text-sm text-muted-foreground" role="status">正在加载资金面舞台…</p>
      )}

      {stage && (
        <>
          {stage.status === "telemetry_only" && (
            <div className="val-banner" data-tone="info" role="status">
              <strong>当前展示实时遥测底座（研判文本更新中）。</strong> 已同步 {stage.coverage.observedSeriesCount} 条官方与市场资金面序列；AI 深度研判与编排完成后将自动升级舞台布局。
            </div>
          )}
          {stage.status === "unavailable" && (
            <div className="val-banner" data-tone="warn" role="status">
              资金面舞台当前暂无可用快照，请在下方「资金面管理」同步数据源。
            </div>
          )}

          <section className="flex flex-col gap-3 rounded-lg border bg-card p-4" aria-label="资金面体制研判">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
                <span>截至 {fmtDate(stage.asOf)}</span>
                {stage.publishedAt && <span>· 发布 {fmtDateTime(stage.publishedAt)}</span>}
                <span className="val-badge" data-tone={REGIME_TONE[stage.regime.status]}>{stage.regime.label}</span>
              </div>
              {stage.reportId && stage.version && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setReaderTarget({
                    reportId: stage.reportId!,
                    version: stage.version!,
                    title: stage.regime.headline,
                  })}
                >
                  阅读完整研判
                </Button>
              )}
            </div>
            <h2 className="text-base font-semibold text-foreground">{stage.regime.headline}</h2>
            <p className="max-w-[78ch] text-sm leading-relaxed text-muted-foreground">{stage.regime.summary}</p>
            {stage.regime.keyTension && (
              <div className="rounded-md border-l-2 border-primary bg-secondary/40 px-3 py-2">
                <div className="text-xs font-semibold text-primary">核心流动性张力</div>
                <p className="mt-0.5 text-xs leading-relaxed text-foreground">{stage.regime.keyTension}</p>
              </div>
            )}
            {(stage.regime.marketImpliedView || stage.regime.variantPerception || stage.regime.whatChanged.length > 0) && (
              <details className="val-disclosure">
                <summary><span className="val-disclosure-label">市场共识、非共识背离与边际变化</span></summary>
                <div className="val-disclosure-body space-y-2.5 text-xs">
                  {stage.regime.marketImpliedView && (
                    <div><strong className="text-foreground">市场共识：</strong><span className="text-muted-foreground">{stage.regime.marketImpliedView}</span></div>
                  )}
                  {stage.regime.variantPerception && (
                    <div><strong className="text-foreground">非共识背离：</strong><span className="text-muted-foreground">{stage.regime.variantPerception}</span></div>
                  )}
                  {stage.regime.whatChanged.length > 0 && (
                    <div>
                      <strong className="text-foreground">本期边际变化：</strong>
                      <ul className="mt-1 list-disc space-y-1 pl-4 text-muted-foreground">
                        {stage.regime.whatChanged.map((item, idx) => <li key={idx}>{item}</li>)}
                      </ul>
                    </div>
                  )}
                </div>
              </details>
            )}
          </section>

          {stage.signals.length > 0 && (
            <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4" aria-label="资金面高频信号">
              {stage.signals.map(sig => (
                <button
                  key={sig.id}
                  type="button"
                  onClick={() => setDrilldown({ seriesId: sig.seriesId, range: "3m", title: sig.label })}
                  className="flex flex-col gap-1 rounded-lg border bg-card p-3 text-left transition-colors hover:bg-muted/50"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium text-muted-foreground">{sig.label}</span>
                    <span className="val-badge shrink-0" data-tone={sig.direction === "up" ? "up" : sig.direction === "down" ? "down" : sig.direction === "stress" ? "warn" : "neutral"}>
                      {sig.formattedDelta1w ?? BASIS_LABEL[sig.basis]}
                    </span>
                  </div>
                  <div className="text-base font-semibold tabular-nums text-foreground">{sig.formattedValue}</div>
                  <p className="line-clamp-2 text-xs text-muted-foreground">{sig.interpretation}</p>
                  <div className="text-xs text-muted-foreground tabular-nums">
                    {BASIS_LABEL[sig.basis]}{sig.obsDate ? ` · ${fmtDate(sig.obsDate)}` : ""}
                  </div>
                </button>
              ))}
            </section>
          )}

          {stage.blocks.length > 0 && (
            <div className="flex flex-col gap-4">
              {stage.blocks.map(block => (
                <CapitalFlowBlockCard
                  key={block.id}
                  block={block}
                  onDrilldown={(seriesId, range, title) => setDrilldown({ seriesId, range, title })}
                  onOpenCompany={onOpenCompany}
                />
              ))}
            </div>
          )}

          <details className="val-disclosure">
            <summary>
              <span className="val-disclosure-label">
                数据口径与覆盖缺口（已观测 {stage.coverage.observedSeriesCount} · 缺失 {stage.coverage.missingSeriesCount}）
              </span>
            </summary>
            <div className="val-disclosure-body space-y-4 text-xs">
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {stage.coverage.pillars.map(p => (
                  <div key={p.pillar} className="flex items-center justify-between rounded-md border px-3 py-2">
                    <span className="font-medium text-foreground">{p.label}</span>
                    <span className="tabular-nums text-muted-foreground">{p.observedCount} / {p.totalCount}</span>
                  </div>
                ))}
              </div>
              {stage.coverage.missingSeries.length > 0 && (
                <div className="space-y-1.5">
                  <div className="font-semibold text-foreground">缺失序列原因</div>
                  {stage.coverage.missingSeries.map(m => (
                    <div key={m.seriesId} className="rounded-md bg-secondary/40 px-3 py-1.5">
                      <span className="font-medium text-foreground">{m.label}</span>
                      <span className="ml-2 text-muted-foreground">({m.provider.toUpperCase()}) · {m.reason}</span>
                    </div>
                  ))}
                </div>
              )}
              {stage.provenance.sources.length > 0 && (
                <div className="space-y-1">
                  <div className="font-semibold text-foreground">公开数据与机构来源（{stage.provenance.sources.length}）</div>
                  <ul className="space-y-1">
                    {stage.provenance.sources.map(src => {
                      const href = safeHttps(src.uri);
                      return (
                        <li key={src.id} className="flex flex-wrap items-baseline gap-2">
                          {href ? (
                            <a href={href} target="_blank" rel="noreferrer" className="underline">{src.title}</a>
                          ) : (
                            <span>{src.title}</span>
                          )}
                          <span className="text-muted-foreground">{fmtDate(src.publishedAt)}</span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          </details>
        </>
      )}

      <MarketReportHistoryTable
        caption="历史资金面研判"
        reports={reports}
        activeKey={activeReportKey}
        currentKeySet={currentKeySet}
        onSelect={selectReport}
        onOpenReader={r => setReaderTarget({ reportId: r.reportId, version: r.version, title: r.title })}
      />

      {children && <AdminDisclosure label="资金面管理">{children}</AdminDisclosure>}

      <CapitalFlowSeriesDialog target={drilldown} onClose={() => setDrilldown(null)} />
      <ResearchReportDialog target={readerTarget} onClose={() => setReaderTarget(null)} />
    </div>
  );
}

function CapitalFlowChartView({
  block,
  onDrilldown,
}: {
  block: CompiledFlowChartBlock;
  onDrilldown: (seriesId: string, range: CapitalFlowSeriesRange, title?: string) => void;
}) {
  const chartData = useMemo(() => {
    return block.dates.map((date, idx) => {
      const row: Record<string, string | number | null> = { date };
      for (const s of block.series) {
        row[s.seriesId] = s.values[idx] ?? null;
      }
      return row;
    });
  }, [block.dates, block.series]);

  const config = Object.fromEntries(
    block.series.map(s => [s.seriesId, { label: s.label, color: SERIES_COLOR_VAR[s.colorToken] ?? "var(--primary)" }]),
  );
  const hasRightAxis = block.series.some(s => s.axis === "right");
  const isBar = block.chartType === "bar" || block.chartType === "waterfall";
  const isArea = block.chartType === "area" || block.chartType === "stacked_area";

  return (
    <div className="flex flex-col gap-3">
      {chartData.length > 0 ? (
        <ChartContainer className="aspect-auto h-60 w-full" config={config}>
          {isBar ? (
            <BarChart accessibilityLayer data={chartData}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="date" minTickGap={24} />
              <YAxis yAxisId="left" width={52} />
              {hasRightAxis && <YAxis yAxisId="right" orientation="right" width={52} />}
              <ChartTooltip content={<ChartTooltipContent />} />
              {block.series.map(s => (
                <Bar
                  key={s.seriesId}
                  yAxisId={s.axis === "right" ? "right" : "left"}
                  dataKey={s.seriesId}
                  fill={`var(--color-${s.seriesId})`}
                  isAnimationActive={false}
                />
              ))}
            </BarChart>
          ) : isArea ? (
            <AreaChart accessibilityLayer data={chartData}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="date" minTickGap={24} />
              <YAxis yAxisId="left" width={52} domain={["auto", "auto"]} />
              {hasRightAxis && <YAxis yAxisId="right" orientation="right" width={52} domain={["auto", "auto"]} />}
              <ChartTooltip content={<ChartTooltipContent />} />
              {block.series.map(s => (
                <Area
                  key={s.seriesId}
                  type="monotone"
                  yAxisId={s.axis === "right" ? "right" : "left"}
                  stackId={block.chartType === "stacked_area" ? "stack" : undefined}
                  dataKey={s.seriesId}
                  stroke={`var(--color-${s.seriesId})`}
                  fill={`var(--color-${s.seriesId})`}
                  fillOpacity={0.2}
                  isAnimationActive={false}
                />
              ))}
            </AreaChart>
          ) : (
            <LineChart accessibilityLayer data={chartData}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="date" minTickGap={24} />
              <YAxis yAxisId="left" width={52} domain={["auto", "auto"]} />
              {hasRightAxis && <YAxis yAxisId="right" orientation="right" width={52} domain={["auto", "auto"]} />}
              <ChartTooltip content={<ChartTooltipContent />} />
              {block.series.map(s => (
                <Line
                  key={s.seriesId}
                  type="monotone"
                  yAxisId={s.axis === "right" ? "right" : "left"}
                  dataKey={s.seriesId}
                  dot={false}
                  stroke={`var(--color-${s.seriesId})`}
                  strokeWidth={2}
                  isAnimationActive={false}
                />
              ))}
            </LineChart>
          )}
        </ChartContainer>
      ) : (
        <p className="text-xs text-muted-foreground">暂无区间序列数据</p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <div className="flex flex-wrap gap-2">
          {block.series.map(s => (
            <Button
              key={s.seriesId}
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={() => onDrilldown(s.seriesId, block.range, s.label)}
            >
              {s.label}{s.formattedLatest ? ` (${s.formattedLatest})` : ""}
            </Button>
          ))}
        </div>
        {block.footerNote && <span>{block.footerNote}</span>}
      </div>
    </div>
  );
}

function CapitalFlowBlockCard({
  block,
  onDrilldown,
  onOpenCompany,
}: {
  block: CompiledCapitalFlowBlock;
  onDrilldown: (seriesId: string, range: CapitalFlowSeriesRange, title?: string) => void;
  onOpenCompany?: (ticker: string) => void;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <div>
        <h3 className="text-sm font-semibold text-foreground">{block.title}</h3>
        {"subtitle" in block && block.subtitle && <p className="mt-0.5 text-xs text-muted-foreground">{block.subtitle}</p>}
      </div>

      {block.kind === "chart" && <CapitalFlowChartView block={block} onDrilldown={onDrilldown} />}

      {block.kind === "leverage_scorecard" && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {block.items.map((item, idx) => (
            <div key={idx} className="flex flex-col gap-1 rounded-md border bg-secondary/30 p-3">
              <div className="flex items-center justify-between gap-2">
                {item.seriesId ? (
                  <button
                    type="button"
                    className="text-left text-xs font-medium text-foreground underline-offset-2 hover:underline"
                    onClick={() => onDrilldown(item.seriesId!, "3m", item.label)}
                  >
                    {item.label}
                  </button>
                ) : (
                  <span className="text-xs font-medium text-foreground">{item.label}</span>
                )}
                <span className="val-badge" data-tone={SCORECARD_TONE[item.status] ?? "neutral"}>
                  {SCORECARD_LABEL[item.status] ?? item.status}
                </span>
              </div>
              <div className="text-base font-semibold tabular-nums text-foreground">{item.formattedValue}</div>
              <div className="flex flex-wrap gap-2 text-xs text-muted-foreground tabular-nums">
                {item.deltaText && <span>{item.deltaText}</span>}
                {item.pctRank3y != null && <span>3Y 分位 {Math.round(item.pctRank3y * 100)}%</span>}
                <span>{BASIS_LABEL[item.basis]}</span>
              </div>
              <p className="text-xs text-muted-foreground">{item.note}</p>
            </div>
          ))}
        </div>
      )}

      {block.kind === "web_intel_brief" && (
        <div className="flex flex-col divide-y">
          {block.cards.map(card => {
            const href = safeHttps(card.sourceUrl);
            return (
              <div key={card.id} className="flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-sm font-medium text-foreground">{card.institution} · {card.topic}</span>
                  <span className="text-xs text-muted-foreground">{fmtDate(card.publishedAt)}</span>
                </div>
                <div className="text-xs font-semibold text-primary tabular-nums">{card.metricLabel}：{card.metricValueText}</div>
                <p className="text-xs leading-relaxed text-muted-foreground">{card.takeaway}</p>
                {href && (
                  <a href={href} target="_blank" rel="noreferrer" className="w-fit text-xs underline">{card.sourceTitle}</a>
                )}
              </div>
            );
          })}
        </div>
      )}

      {block.kind === "flow_matrix" && (
        <div className="min-w-0 overflow-x-auto" tabIndex={0}>
          <Table className="min-w-[44rem] tabular-nums">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">指标</TableHead>
                <TableHead scope="col">口径</TableHead>
                <TableHead scope="col" className="text-right">最新值</TableHead>
                <TableHead scope="col" className="text-right">1W</TableHead>
                <TableHead scope="col" className="text-right">4W</TableHead>
                <TableHead scope="col" className="text-right">3Y 分位</TableHead>
                <TableHead scope="col" className="text-right">1Y Z</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {block.rows.map(row => (
                <TableRow key={row.id} className="cursor-pointer" onClick={() => onDrilldown(row.seriesId, "3m", row.label)}>
                  <TableCell className="font-medium text-foreground">{row.label}</TableCell>
                  <TableCell><span className="ra-badge">{BASIS_LABEL[row.basis]}</span></TableCell>
                  <TableCell className="text-right font-semibold">{row.formattedValue}</TableCell>
                  <TableCell className="text-right text-xs">{fmtSigned(row.delta1w)}</TableCell>
                  <TableCell className="text-right text-xs">{fmtSigned(row.delta4w)}</TableCell>
                  <TableCell className="text-right text-xs">{row.pctRank3y != null ? `${Math.round(row.pctRank3y * 100)}%` : "—"}</TableCell>
                  <TableCell className="text-right text-xs">{row.zscore1y != null ? row.zscore1y.toFixed(2) : "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {block.kind === "positioning_gauge" && (
        <div className="grid gap-3 sm:grid-cols-2">
          {block.items.map(item => {
            const pct = item.pctRank3y != null ? Math.min(100, Math.max(0, Math.round(item.pctRank3y * 100))) : null;
            return (
              <button
                key={item.seriesId}
                type="button"
                onClick={() => onDrilldown(item.seriesId, "1y", item.label)}
                className="flex flex-col gap-1.5 rounded-md border bg-secondary/30 p-3 text-left transition-colors hover:bg-muted/50"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-foreground">{item.label}</span>
                  <span className="font-semibold tabular-nums">{item.formattedValue}</span>
                </div>
                <div className="val-spectrum-rail">
                  {pct != null && (
                    <div className="val-spectrum-band" style={{ left: "0%", width: `${Math.max(3, pct)}%` }} />
                  )}
                </div>
                <div className="flex justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                  <span>{item.extremeLowLabel ?? "低分位"}</span>
                  <span>{pct != null ? `${pct}% 分位` : "—"}</span>
                  <span>{item.extremeHighLabel ?? "高分位"}</span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {block.kind === "corporate_tape" && (
        <div className="flex flex-col divide-y">
          {block.items.map((item, idx) => (
            <div key={idx} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0 text-xs">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                {onOpenCompany ? (
                  <Button type="button" size="sm" variant="link" className="h-auto p-0 font-mono font-semibold" onClick={() => onOpenCompany(item.ticker)}>
                    {item.ticker}
                  </Button>
                ) : (
                  <code className="ra-mono font-semibold">{item.ticker}</code>
                )}
                <span className="ra-badge">{EVENT_KIND_LABEL[item.eventKind] ?? item.eventKind}</span>
                <span className="text-foreground">{item.headline}</span>
              </div>
              <div className="flex items-center gap-2 text-muted-foreground tabular-nums">
                <span className="font-medium text-foreground">{item.metricText}</span>
                <span>{fmtDate(item.eventDate)}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {block.kind === "claim_brief" && (
        <div className="flex flex-col gap-3">
          {block.claims.map(claim => (
            <div key={claim.id} className="flex flex-col gap-1.5 rounded-md border bg-secondary/30 p-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="ra-badge">{({ fact: "事实", inference: "推断", scenario: "情景" } as Record<string, string>)[claim.kind] ?? claim.kind}</span>
                <span className="text-sm font-medium text-foreground">{claim.title}</span>
              </div>
              <p className="text-sm leading-relaxed text-foreground">{claim.statement}</p>
              {claim.impactChannels.length > 0 && (
                <div className="text-muted-foreground">传导：{claim.impactChannels.join("；")}</div>
              )}
              {claim.counterEvidence.length > 0 && (
                <div className="text-muted-foreground">反证：{claim.counterEvidence.join("；")}</div>
              )}
              <div className="text-muted-foreground">验证：{claim.verification}</div>
            </div>
          ))}
        </div>
      )}

      {block.kind === "scenario_watch" && (
        <div className="grid gap-3 md:grid-cols-3">
          {block.scenarios.map((sc, idx) => (
            <div key={idx} className="flex flex-col gap-1.5 rounded-md border bg-secondary/30 p-3 text-xs">
              <div className="flex items-center justify-between gap-2 font-semibold text-foreground">
                <span>{SCENARIO_NAME_LABEL[sc.name] ?? sc.name}</span>
                {sc.probabilityText && <span className="text-muted-foreground">{sc.probabilityText}</span>}
              </div>
              <p className="text-foreground">{sc.triggerCondition}</p>
              {sc.currentReading && <div className="text-muted-foreground">当前读数：{sc.currentReading}</div>}
              <p className="text-muted-foreground">{sc.transmission}</p>
              {sc.assetsAffected.length > 0 && (
                <div className="text-muted-foreground">关联资产：{sc.assetsAffected.join("、")}</div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function CapitalFlowSeriesDialog({
  target,
  onClose,
}: {
  target: { seriesId: string; range: CapitalFlowSeriesRange; title?: string } | null;
  onClose: () => void;
}) {
  const [rangeOverride, setRangeOverride] = useState<{ seriesId: string; range: CapitalFlowSeriesRange } | null>(null);
  const activeRange = target && rangeOverride?.seriesId === target.seriesId ? rangeOverride.range : (target?.range ?? "3m");
  const url = target ? `/api/business/v1/capital-flow/series/${encodeURIComponent(target.seriesId)}?range=${activeRange}` : null;
  const feed = usePublicMarketFeed<CapitalFlowSeriesDetailResponse>(url);
  const detail = feed?.data;

  const chartPoints = useMemo(
    () => (detail?.points ?? []).map(pt => ({ date: pt.obsDate, value: pt.value })),
    [detail?.points],
  );

  return (
    <Dialog open={Boolean(target)} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{detail?.series.labelZh ?? target?.title ?? "资金面序列明细"}</DialogTitle>
          <DialogDescription>
            {detail ? `${detail.series.provider} · ${detail.series.seriesId} · ${BASIS_LABEL[detail.series.basis]}` : target?.seriesId ?? ""}
          </DialogDescription>
        </DialogHeader>

        {target && (
          <div className="flex flex-wrap gap-1.5">
            {FLOW_RANGES.map(r => (
              <Button
                key={r}
                type="button"
                size="sm"
                variant={activeRange === r ? "default" : "outline"}
                onClick={() => setRangeOverride({ seriesId: target.seriesId, range: r })}
              >
                {r.toUpperCase()}
              </Button>
            ))}
          </div>
        )}

        {!feed && <p className="text-sm text-muted-foreground" role="status">正在加载历史序列…</p>}
        {feed?.failure && <p className="text-sm text-destructive" role="alert">读取序列失败。</p>}

        {detail && (
          <div className="flex flex-col gap-4">
            {chartPoints.length > 0 && (
              <ChartContainer
                className="aspect-auto h-56 w-full"
                config={{ value: { label: detail.series.unit || "数值", color: "var(--primary)" } }}
              >
                <LineChart accessibilityLayer data={chartPoints}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="date" minTickGap={24} />
                  <YAxis width={52} domain={["auto", "auto"]} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Line type="monotone" dataKey="value" dot={false} stroke="var(--color-value)" strokeWidth={2} isAnimationActive={false} />
                </LineChart>
              </ChartContainer>
            )}
            <dl className="grid grid-cols-2 gap-3 rounded-lg border p-3 text-xs sm:grid-cols-4 tabular-nums">
              <div><dt className="text-muted-foreground">最新值</dt><dd className="font-semibold">{detail.latest.formattedValue ?? "—"}</dd></div>
              <div><dt className="text-muted-foreground">1W 变动</dt><dd className="font-semibold">{fmtSigned(detail.latest.delta1w)}</dd></div>
              <div><dt className="text-muted-foreground">3Y 分位</dt><dd className="font-semibold">{detail.latest.pctRank3y != null ? `${Math.round(detail.latest.pctRank3y * 100)}%` : "—"}</dd></div>
              <div><dt className="text-muted-foreground">1Y Z-Score</dt><dd className="font-semibold">{detail.latest.zscore1y != null ? detail.latest.zscore1y.toFixed(2) : "—"}</dd></div>
            </dl>
            {detail.components.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-foreground">构成子序列</div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {detail.components.map(c => (
                    <div key={c.seriesId} className="flex items-center justify-between rounded-md border px-3 py-2 text-xs tabular-nums">
                      <span>{c.labelZh}</span>
                      <span className="font-semibold">{c.latestValue != null ? `${c.latestValue.toFixed(2)} ${c.unit}` : "—"}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {safeHttps(detail.series.sourceUrl) && (
              <a href={safeHttps(detail.series.sourceUrl)} target="_blank" rel="noreferrer" className="text-xs underline">
                查看原始数据源（{detail.series.provider}）
              </a>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
