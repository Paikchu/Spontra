import { useMemo, useRef, useState, type ReactNode } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { Button } from "@/web/shared/ui/button";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/web/shared/ui/chart";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/web/shared/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/web/shared/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/web/shared/ui/tabs";
import type {
  MacroSeriesDetailResponse,
  MacroSignal,
  MacroValuationPack,
} from "@/src/agents/market/macro/contract";
import type { MacroChartSeriesData, MacroStageBlock, MacroStageResponse } from "@/src/agents/market/macro/stage/contract";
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

const STANCE_LABEL: Record<string, { text: string; tone: "up" | "down" | "neutral" }> = {
  supportive: { text: "偏宽松/支撑", tone: "up" },
  headwind: { text: "逆风/收紧", tone: "down" },
  neutral: { text: "中性", tone: "neutral" },
};

const SPREAD_SIGNAL_LABEL: Record<string, string> = {
  tightening: "收窄",
  widening: "走阔",
  neutral: "中性",
};

const DIRECTION_LABEL: Record<string, { text: string; tone: "up" | "down" | "warn" }> = {
  easing: { text: "宽松传导", tone: "up" },
  tightening: { text: "收紧传导", tone: "down" },
  mixed: { text: "双向分化", tone: "warn" },
};

const SIGNAL_SEVERITY_LABEL: Record<MacroSignal["severity"], { text: string; tone: "up" | "down" | "warn" | "neutral" }> = {
  critical: { text: "高危预警", tone: "down" },
  alert: { text: "预警", tone: "down" },
  watch: { text: "关注", tone: "warn" },
  normal: { text: "正常", tone: "neutral" },
};

const CURVE_STATUS_LABEL: Record<string, { text: string; tone: "up" | "down" | "warn" | "neutral" }> = {
  deeply_inverted: { text: "深度倒挂", tone: "down" },
  inverted_broad: { text: "全面倒挂", tone: "down" },
  inverted_partial: { text: "局部倒挂", tone: "down" },
  bull_steepening_uninvert: { text: "牛陡解倒挂", tone: "warn" },
  flat: { text: "曲线平坦", tone: "warn" },
  normal: { text: "正向陡峭", tone: "up" },
};

const COLOR_MAP: Record<MacroChartSeriesData["colorToken"], string> = {
  blue: "var(--primary)",
  teal: "var(--gain)",
  amber: "var(--caution)",
  coral: "var(--danger)",
  purple: "var(--chart-2)",
};

const MACRO_RANGES = ["1m", "3m", "1y", "3y"] as const;

function fmtMetric(value: number | null | undefined, unit: string): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (unit === "%") return `${value.toFixed(2)}%`;
  if (unit === "bps") return `${Math.round(value)} bps`;
  if (unit === "USD Bn") return Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(2)}T` : `${value.toFixed(1)}B`;
  if (unit === "T USD") return `${value.toFixed(2)}T`;
  if (unit === "contracts") return `${Math.round(value).toLocaleString("en-US")}`;
  if (unit === "ratio" || unit === "x") return `${value.toFixed(2)}x`;
  if (unit === "net %") return `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
  return `${value.toFixed(2)}${unit ? ` ${unit}` : ""}`;
}

function fmtSignedDelta(value: number | null | undefined, unit: string): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : "";
  if (unit === "%") return `${sign}${value.toFixed(2)}pp`;
  if (unit === "bps") return `${sign}${Math.round(value)} bps`;
  if (unit === "USD Bn") return `${sign}${Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(2)}T` : `${value.toFixed(1)}B`}`;
  if (unit === "T USD") return `${sign}${value.toFixed(2)}T`;
  if (unit === "contracts") return `${sign}${Math.round(value).toLocaleString("en-US")}`;
  if (unit === "ratio" || unit === "x") return `${sign}${value.toFixed(2)}x`;
  if (unit === "net %") return `${sign}${value.toFixed(1)}pp`;
  return `${sign}${value.toFixed(2)}${unit ? ` ${unit}` : ""}`;
}

function fmtDecimalPct(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `${(value * 100).toFixed(digits)}%`;
}

function mergeChartSeries(series: MacroChartSeriesData[]) {
  const byDate = new Map<string, Record<string, string | number | null>>();
  for (const s of series) {
    for (const pt of s.points) {
      const row = byDate.get(pt.date) ?? { date: pt.date };
      row[s.seriesId] = pt.value;
      byDate.set(pt.date, row);
    }
  }
  return [...byDate.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

export function AppMacro({ refreshKey = 0, children }: { refreshKey?: number; children?: ReactNode }) {
  const topRef = useRef<HTMLDivElement>(null);
  const [selectedTarget, setSelectedTarget] = useMarketUrlTarget();
  const [activeTabId, setActiveTabId] = useState("overview");
  const [inspectSeries, setInspectSeries] = useState<{ id: string; title: string } | null>(null);
  const [readerTarget, setReaderTarget] = useState<{ reportId: string; version: string; title?: string } | null>(null);

  const listFeed = usePublicMarketFeed<PublicResearchList>("/api/business/v1/research?type=macro&history=all", refreshKey);
  const reports = useMemo(() => listFeed?.data?.reports ?? [], [listFeed?.data?.reports]);

  const liveStageUrl = "/api/business/v1/macro/stage?lang=zh-CN";
  const stageUrl = selectedTarget
    ? `/api/business/v1/macro/stage?lang=zh-CN&reportId=${encodeURIComponent(selectedTarget.reportId)}&version=${encodeURIComponent(selectedTarget.version)}`
    : liveStageUrl;

  const liveFeed = usePublicMarketFeed<MacroStageResponse>(liveStageUrl, refreshKey);
  const selectedFeed = usePublicMarketFeed<MacroStageResponse>(selectedTarget ? stageUrl : null, refreshKey);
  const stage = selectedTarget ? (selectedFeed?.data ?? liveFeed?.data) : liveFeed?.data;
  const stageLoading = selectedTarget ? !selectedFeed : !liveFeed;
  const stageFailed = selectedTarget ? Boolean(selectedFeed?.failure) : Boolean(liveFeed?.failure);

  const currentKeySet = useMemo(() => {
    const set = new Set<string>();
    const liveMeta = liveFeed?.data?.reportMeta;
    if (liveMeta) {
      set.add(reportKey({ reportId: liveMeta.reportId, version: liveMeta.version }));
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
  }, [liveFeed?.data?.reportMeta, reports]);

  const activeReportKey = selectedTarget
    ? reportKey(selectedTarget)
    : stage?.reportMeta
      ? reportKey({ reportId: stage.reportMeta.reportId, version: stage.reportMeta.version })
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

  const activeTab = stage?.tabs.find(t => t.id === activeTabId) ?? stage?.tabs[0];

  return (
    <div ref={topRef} className="val-stage">
      <MarketVersionBar
        label="宏观报告"
        reports={reports}
        activeKey={activeReportKey}
        currentKeySet={currentKeySet}
        isHistorical={isHistorical}
        onSelect={selectReport}
        onResetCurrent={() => selectReport(null)}
      />

      {selectedTarget && stageLoading && (
        <div className="val-banner" data-tone="info" role="status">
          正在读取所选历史宏观报告舞台…
        </div>
      )}

      {isHistorical && stage?.reportMeta && !stageLoading && (
        <div className="val-banner flex flex-wrap items-center justify-between gap-2" data-tone="info" role="status">
          <span>
            当前正查看历史宏观快照（截至 {fmtDate(stage.asOf)} · 发布 {fmtDateTime(stage.reportMeta.publishedAt)} · {stage.reportMeta.headline}）。
          </span>
          <Button type="button" size="sm" variant="outline" onClick={() => selectReport(null)}>
            切换回当前线上版本
          </Button>
        </div>
      )}

      {!stage && stageFailed && (
        <p className="text-sm text-destructive" role="alert">读取宏观线上舞台失败，请刷新重试。</p>
      )}
      {!stage && !stageFailed && (
        <p className="text-sm text-muted-foreground" role="status">正在加载宏观舞台…</p>
      )}

      {stage && (
        <>
          <section aria-label="宏观体制总览">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-foreground">{stage.regime.label}</h2>
                  {stage.liquidityRegime && (
                    <span className="val-badge" data-tone="neutral">
                      {stage.liquidityRegime.label}
                    </span>
                  )}
                  <span className="val-badge" data-tone={stage.mode === "compiled_report" ? "up" : "neutral"}>
                    {stage.mode === "compiled_report" ? "双路反证已发布" : "遥测"}
                  </span>
                  <span className="val-badge" data-tone="neutral">
                    置信度 {Math.round(stage.regime.confidence * 100)}%
                  </span>
                </div>
                <p className="max-w-[78ch] text-sm leading-relaxed text-muted-foreground">{stage.regime.summary}</p>
                {stage.liquidityRegime && (
                  <p className="max-w-[78ch] text-xs leading-relaxed text-muted-foreground">{stage.liquidityRegime.summary}</p>
                )}
              </div>
              {stage.reportMeta && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setReaderTarget({
                    reportId: stage.reportMeta!.reportId,
                    version: stage.reportMeta!.version,
                    title: stage.reportMeta!.headline,
                  })}
                >
                  阅读完整研报
                </Button>
              )}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
              <span>截至 {fmtDate(stage.asOf)}</span>
              {stage.materialAnchorHash && <span>锚点 <code className="ra-mono">{stage.materialAnchorHash.slice(0, 12)}</code></span>}
              {stage.reportMeta && <span>发布 {fmtDateTime(stage.reportMeta.publishedAt)}</span>}
              {stage.reportMeta && <span>版本 <code className="ra-mono">{stage.reportMeta.version.slice(0, 12)}</code></span>}
            </div>
          </section>

          {(() => {
            const curve = stage.yieldCurveAnalysis;
            const alertSignals = (stage.signals ?? []).filter(s => s.severity === "critical" || s.severity === "alert");
            const showCurveBanner = Boolean(curve && (curve.isInverted || curve.status === "bull_steepening_uninvert"));
            if (!showCurveBanner && alertSignals.length === 0) return null;
            const lead = alertSignals[0] ?? null;
            return (
              <section
                aria-label="宏观风险主动预警"
                className="rounded-lg border border-[var(--danger)]/40 bg-[var(--danger-soft)]/50 p-4 flex flex-col gap-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="val-badge" data-tone="down">
                      {showCurveBanner ? (CURVE_STATUS_LABEL[curve!.status]?.text ?? "倒挂预警") : "宏观预警"}
                    </span>
                    <span className="text-sm font-semibold text-foreground">
                      {showCurveBanner ? curve!.headlineZh : lead!.titleZh}
                    </span>
                  </div>
                  {alertSignals.length > 1 && (
                    <span className="text-xs text-muted-foreground">
                      共 {alertSignals.length} 项活跃宏观预警
                    </span>
                  )}
                </div>
                <div className="grid gap-3 md:grid-cols-3 text-xs leading-relaxed">
                  <div className="rounded-md bg-background/75 p-2.5">
                    <div className="font-semibold text-foreground">说明了什么</div>
                    <p className="mt-1 text-muted-foreground">{showCurveBanner ? curve!.whatItMeansZh : lead!.whatItMeansZh}</p>
                  </div>
                  <div className="rounded-md bg-background/75 p-2.5">
                    <div className="font-semibold text-foreground">对仓位的影响</div>
                    <p className="mt-1 text-muted-foreground">{showCurveBanner ? curve!.portfolioImpactZh : lead!.portfolioImpactZh}</p>
                  </div>
                  <div className="rounded-md bg-background/75 p-2.5">
                    <div className="font-semibold text-foreground">对公司估值的影响</div>
                    <p className="mt-1 text-muted-foreground">{showCurveBanner ? curve!.valuationImpactZh : lead!.valuationImpactZh}</p>
                  </div>
                </div>
              </section>
            );
          })()}

          {stage.keyMetrics.length > 0 && (
            <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="核心宏观指标">
              {stage.keyMetrics.map(item => {
                const stance = STANCE_LABEL[item.stance] ?? STANCE_LABEL.neutral!;
                return (
                  <button
                    key={item.seriesId}
                    type="button"
                    onClick={() => setInspectSeries({ id: item.seriesId, title: item.title })}
                    className="-mx-2 flex flex-col gap-1 rounded-sm p-2 text-left transition-colors hover:bg-muted/45"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-xs text-muted-foreground">{item.title}</span>
                      <span className="val-badge shrink-0" data-tone={stance.tone}>{stance.text}</span>
                    </div>
                    <div className="text-base font-semibold tabular-nums text-foreground">
                      {fmtMetric(item.latestValue, item.unit)}
                    </div>
                    <div className="flex flex-wrap gap-2 text-xs text-muted-foreground tabular-nums">
                      <span>{fmtSignedDelta(item.deltaAbs, item.unit)}</span>
                      {item.zScore3y != null && <span>{item.zScore3y.toFixed(1)}σ</span>}
                    </div>
                  </button>
                );
              })}
            </section>
          )}

          {stage.tabs.length > 0 && (
            <Tabs value={activeTab?.id ?? stage.tabs[0]!.id} onValueChange={setActiveTabId} className="gap-4">
              <TabsList className="w-full justify-start overflow-x-auto overflow-y-hidden no-scrollbar sm:w-fit">
                {stage.tabs.map(t => (
                  <TabsTrigger key={t.id} value={t.id}>{t.title}</TabsTrigger>
                ))}
              </TabsList>
              {stage.tabs.map(t => (
                <TabsContent key={t.id} value={t.id} className="flex flex-col gap-6">
                  {t.blocks.map(block => (
                    <MacroBlockCard
                      key={block.id}
                      block={block}
                      onInspectSeries={(id, title) => setInspectSeries({ id, title })}
                    />
                  ))}
                </TabsContent>
              ))}
            </Tabs>
          )}
        </>
      )}

      <MarketReportHistoryTable
        caption="历史宏观报告"
        reports={reports}
        activeKey={activeReportKey}
        currentKeySet={currentKeySet}
        onSelect={selectReport}
        onOpenReader={r => setReaderTarget({ reportId: r.reportId, version: r.version, title: r.title })}
      />

      {children && <AdminDisclosure label="宏观管理">{children}</AdminDisclosure>}

      <MacroSeriesDialog series={inspectSeries} onClose={() => setInspectSeries(null)} />
      <ResearchReportDialog target={readerTarget} onClose={() => setReaderTarget(null)} />
    </div>
  );
}

function MacroValuationAnchors({ pack }: { pack: MacroValuationPack }) {
  const d = pack.discountAnchors;
  const g = pack.growthAnchors;
  const cells = [
    ["10Y 无风险锚", fmtDecimalPct(d.riskFree10y)],
    ["10Y 实际利率", fmtDecimalPct(d.realRate10y)],
    ["隐含 ERP", fmtDecimalPct(d.impliedErp)],
    ["HY 信用利差", d.hyOasBps != null ? `${Math.round(d.hyOasBps)} bps` : "—"],
    ["有效债务成本锚", fmtDecimalPct(d.effectiveCostOfDebtAnchor)],
    ["长期名义增长锚", fmtDecimalPct(g.longRunNominalGrowth)],
    ["永续增长上限", fmtDecimalPct(g.terminalGrowthCeiling)],
    ["信用利差边际", SPREAD_SIGNAL_LABEL[d.waccSpreadSignal] ?? d.waccSpreadSignal],
  ] as const;

  return (
    <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {cells.map(([label, val]) => (
        <div key={label}>
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">{val}</dd>
        </div>
      ))}
    </dl>
  );
}

function MacroBlockCard({
  block,
  onInspectSeries,
}: {
  block: MacroStageBlock;
  onInspectSeries: (seriesId: string, title: string) => void;
}) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-sm font-semibold text-foreground">{block.title}</h3>
      {block.subtitle && <p className="text-xs text-muted-foreground">{block.subtitle}</p>}

      {block.type === "macro_signals" && (
        <div className="grid gap-3 md:grid-cols-2">
          {block.signals.map(sig => {
            const sev = SIGNAL_SEVERITY_LABEL[sig.severity] ?? SIGNAL_SEVERITY_LABEL.normal;
            return (
              <div
                key={sig.signalId}
                className={`rounded-lg border p-3.5 flex flex-col gap-2 ${
                  sig.severity === "critical" || sig.severity === "alert"
                    ? "border-[var(--danger)]/40 bg-[var(--danger-soft)]/25"
                    : sig.severity === "watch"
                      ? "border-[var(--caution)]/40 bg-[var(--caution-soft)]/25"
                      : "border-border bg-card"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-foreground">{sig.titleZh}</span>
                  <span className="val-badge shrink-0" data-tone={sev.tone}>{sev.text}</span>
                </div>
                {sig.metrics.length > 0 && (
                  <div className="flex flex-wrap gap-3 text-xs tabular-nums">
                    {sig.metrics.map((m, idx) => (
                      <button
                        key={`${sig.signalId}-m-${idx}`}
                        type="button"
                        disabled={!m.seriesId}
                        onClick={() => m.seriesId && onInspectSeries(m.seriesId, m.labelZh)}
                        className="rounded bg-secondary/70 px-2 py-0.5 text-left transition-colors hover:bg-secondary disabled:cursor-default"
                      >
                        <span className="text-muted-foreground">{m.labelZh} </span>
                        <span className="font-semibold text-foreground">{m.value}</span>
                      </button>
                    ))}
                  </div>
                )}
                <div className="space-y-1.5 text-xs leading-relaxed text-muted-foreground">
                  <p><span className="font-medium text-foreground">说明了什么：</span>{sig.whatItMeansZh}</p>
                  <p><span className="font-medium text-foreground">仓位影响：</span>{sig.portfolioImpactZh}</p>
                  <p><span className="font-medium text-foreground">估值影响：</span>{sig.valuationImpactZh}</p>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {block.type === "valuation_anchors" && <MacroValuationAnchors pack={block.valuationPack} />}

      {block.type === "yield_curve" && (() => {
        const analysis = block.yieldCurveAnalysis;
        const isInverted = Boolean(analysis?.isInverted || (block.slope10y2yBps != null && block.slope10y2yBps < 0) || (block.slope10y3mBps != null && block.slope10y3mBps < 0));
        const statusBadge = analysis ? CURVE_STATUS_LABEL[analysis.status] : (isInverted ? CURVE_STATUS_LABEL.inverted_partial : CURVE_STATUS_LABEL.normal);
        return (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {statusBadge && <span className="val-badge" data-tone={statusBadge.tone}>{statusBadge.text}</span>}
              {analysis?.isInverted && analysis.inversionDurationDays > 0 && (
                <span className="text-muted-foreground tabular-nums">已连续倒挂 {analysis.inversionDurationDays} 个交易日</span>
              )}
              {analysis && <span className="text-muted-foreground">{analysis.headlineZh}</span>}
            </div>
            <ChartContainer
              className="aspect-auto h-52 w-full"
              config={{ yieldPct: { label: "收益率 (%)", color: isInverted ? "var(--danger)" : "var(--primary)" } }}
            >
              <LineChart accessibilityLayer data={block.tenors}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="label" />
                <YAxis width={48} domain={["auto", "auto"]} tickFormatter={v => `${v}%`} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <Line type="monotone" dataKey="yieldPct" stroke="var(--color-yieldPct)" strokeWidth={2.2} isAnimationActive={false} />
              </LineChart>
            </ChartContainer>
            <div className="flex flex-wrap gap-4 text-xs text-muted-foreground tabular-nums">
              <span className={block.slope10y2yBps != null && block.slope10y2yBps < 0 ? "font-semibold text-[var(--danger)]" : ""}>
                10Y-2Y: {block.slope10y2yBps != null ? `${Math.round(block.slope10y2yBps)} bps` : "—"}
              </span>
              <span className={block.slope10y3mBps != null && block.slope10y3mBps < 0 ? "font-semibold text-[var(--danger)]" : ""}>
                10Y-3M: {block.slope10y3mBps != null ? `${Math.round(block.slope10y3mBps)} bps` : "—"}
              </span>
              {block.slope30y2yBps != null && (
                <span className={block.slope30y2yBps < 0 ? "font-semibold text-[var(--danger)]" : ""}>
                  30Y-2Y: {Math.round(block.slope30y2yBps)} bps
                </span>
              )}
              {block.slope2y3mBps != null && (
                <span className={block.slope2y3mBps < 0 ? "font-semibold text-[var(--danger)]" : ""}>
                  2Y-3M: {Math.round(block.slope2y3mBps)} bps
                </span>
              )}
            </div>
            {analysis && (
              <div className="grid gap-2.5 md:grid-cols-3 text-xs leading-relaxed text-muted-foreground">
                <div className="rounded-md border border-border p-2.5">
                  <div className="font-semibold text-foreground">曲线信号含义</div>
                  <p className="mt-1">{analysis.whatItMeansZh}</p>
                </div>
                <div className="rounded-md border border-border p-2.5">
                  <div className="font-semibold text-foreground">对仓位与杠杆影响</div>
                  <p className="mt-1">{analysis.portfolioImpactZh}</p>
                </div>
                <div className="rounded-md border border-border p-2.5">
                  <div className="font-semibold text-foreground">对公司估值影响</div>
                  <p className="mt-1">{analysis.valuationImpactZh}</p>
                </div>
              </div>
            )}
            {block.note && <p className="text-xs text-muted-foreground">{block.note}</p>}
          </div>
        );
      })()}

      {block.type === "chart" && (() => {
        const merged = mergeChartSeries(block.series);
        const config = Object.fromEntries(
          block.series.map(s => [s.seriesId, { label: s.label, color: COLOR_MAP[s.colorToken] }]),
        );
        const hasNegativeValues = block.series.some(s => s.points.some(pt => pt.value < 0));
        return (
          <div className="flex flex-col gap-2">
            <ChartContainer className="aspect-auto h-56 w-full" config={config}>
              {block.chartKind === "bar" ? (
                <BarChart accessibilityLayer data={merged}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="date" minTickGap={24} />
                  <YAxis width={52} />
                  {hasNegativeValues && <ReferenceLine y={0} stroke="var(--danger)" strokeDasharray="3 3" />}
                  <ChartTooltip content={<ChartTooltipContent />} />
                  {block.series.map(s => (
                    <Bar key={s.seriesId} dataKey={s.seriesId} fill={`var(--color-${s.seriesId})`} isAnimationActive={false} />
                  ))}
                </BarChart>
              ) : (
                <LineChart accessibilityLayer data={merged}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="date" minTickGap={24} />
                  <YAxis width={52} domain={["auto", "auto"]} />
                  {hasNegativeValues && <ReferenceLine y={0} stroke="var(--danger)" strokeDasharray="3 3" />}
                  <ChartTooltip content={<ChartTooltipContent />} />
                  {block.series.map(s => (
                    <Line key={s.seriesId} type="monotone" dataKey={s.seriesId} dot={false} stroke={`var(--color-${s.seriesId})`} strokeWidth={2} isAnimationActive={false} />
                  ))}
                </LineChart>
              )}
            </ChartContainer>
            {block.series.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {block.series.map(s => (
                  <Button
                    key={s.seriesId}
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => onInspectSeries(s.seriesId, s.label)}
                  >
                    下钻 {s.label}
                  </Button>
                ))}
              </div>
            )}
          </div>
        );
      })()}

      {block.type === "macro_matrix" && (
        <div className="min-w-0 overflow-x-auto" tabIndex={0}>
          <Table className="min-w-[40rem] tabular-nums">
            <TableHeader>
              <TableRow>
                <TableHead scope="col">指标</TableHead>
                <TableHead scope="col">支柱</TableHead>
                <TableHead scope="col" className="text-right">最新值</TableHead>
                <TableHead scope="col" className="text-right">变动</TableHead>
                <TableHead scope="col" className="text-right">3Y Z-Score</TableHead>
                <TableHead scope="col">状态</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {block.rows.map(row => {
                const stance = STANCE_LABEL[row.stance] ?? STANCE_LABEL.neutral!;
                return (
                  <TableRow key={row.seriesId} className="cursor-pointer" onClick={() => onInspectSeries(row.seriesId, row.title)}>
                    <TableCell className="font-medium text-foreground">{row.title}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{row.pillarLabel}</TableCell>
                    <TableCell className="text-right font-semibold">{fmtMetric(row.latestValue, row.unit)}</TableCell>
                    <TableCell className="text-right text-xs">{fmtSignedDelta(row.deltaAbs, row.unit)}</TableCell>
                    <TableCell className="text-right text-xs">{row.zScore3y != null ? row.zScore3y.toFixed(2) : "—"}</TableCell>
                    <TableCell><span className="val-badge" data-tone={stance.tone}>{stance.text}</span></TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {block.type === "scenario_watch" && (
        <div className="flex flex-col gap-4">
          <div className="grid gap-4 md:grid-cols-3">
            {block.scenarios.map(sc => (
              <div key={sc.id} className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2 text-xs font-semibold text-foreground">
                  <span>{sc.labelZh}</span>
                  <span className="tabular-nums text-muted-foreground">
                    p={Math.round(sc.probability * 100)}% · WACC {sc.waccShiftBps >= 0 ? "+" : ""}{Math.round(sc.waccShiftBps)}bps
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">{sc.summaryZh}</p>
              </div>
            ))}
          </div>
          {block.stressShocks.length > 0 && (
            <div className="min-w-0 overflow-x-auto">
              <Table className="tabular-nums">
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">压力情景</TableHead>
                    <TableHead scope="col" className="text-right">Rf 冲击</TableHead>
                    <TableHead scope="col" className="text-right">ERP 冲击</TableHead>
                    <TableHead scope="col" className="text-right">HY OAS</TableHead>
                    <TableHead scope="col" className="text-right">增长冲击</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {block.stressShocks.map(sh => (
                    <TableRow key={sh.id}>
                      <TableCell className="font-medium">{sh.labelZh}</TableCell>
                      <TableCell className="text-right">{sh.rfDeltaBps >= 0 ? "+" : ""}{Math.round(sh.rfDeltaBps)} bps</TableCell>
                      <TableCell className="text-right">{sh.erpDeltaBps >= 0 ? "+" : ""}{Math.round(sh.erpDeltaBps)} bps</TableCell>
                      <TableCell className="text-right">{sh.hyOasDeltaBps >= 0 ? "+" : ""}{Math.round(sh.hyOasDeltaBps)} bps</TableCell>
                      <TableCell className="text-right">{sh.growthDeltaBps >= 0 ? "+" : ""}{Math.round(sh.growthDeltaBps)} bps</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      )}

      {block.type === "transmission_map" && (
        <div className="flex flex-col gap-3">
          {block.links.map((link, idx) => {
            const dir = DIRECTION_LABEL[link.direction] ?? { text: link.direction, tone: "warn" as const };
            return (
              <div key={idx} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium text-foreground">{link.macroDriver}</span>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-primary">{link.valuationParameter}</span>
                    <span className="val-badge" data-tone={dir.tone}>{dir.text}</span>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">{link.transmissionChannel} · {link.magnitudeNote}</p>
              </div>
            );
          })}
        </div>
      )}

      {block.type === "web_intel_brief" && (
        <div className="flex flex-col gap-3">
          {block.items.map((item, idx) => {
            const href = safeHttps(item.url);
            return (
              <div key={idx} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  {href ? (
                    <a href={href} target="_blank" rel="noreferrer" className="text-sm font-medium underline underline-offset-2">{item.title}</a>
                  ) : (
                    <span className="text-sm font-medium">{item.title}</span>
                  )}
                  <span className="text-xs text-muted-foreground">{item.source}{item.publishedAt ? ` · ${fmtDate(item.publishedAt)}` : ""}</span>
                </div>
                <p className="text-xs leading-relaxed text-foreground">{item.takeaway}</p>
                <p className="text-xs text-muted-foreground">估值影响：{item.impact}</p>
              </div>
            );
          })}
        </div>
      )}

      {block.type === "claim_brief" && (
        <div className="flex flex-col gap-3">
          {block.claims.map(c => (
            <div key={c.claimId} className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-foreground">{c.headline}</span>
                <span className="text-xs text-muted-foreground tabular-nums">置信度 {Math.round(c.confidence * 100)}%</span>
              </div>
              <p className="text-xs leading-relaxed text-foreground">{c.statement}</p>
              <p className="text-xs text-muted-foreground">证伪触发：{c.invalidationCondition}</p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function MacroSeriesDialog({
  series,
  defaultRange = "3m",
  onClose,
}: {
  series: { id: string; title: string } | null;
  defaultRange?: (typeof MACRO_RANGES)[number];
  onClose: () => void;
}) {
  return (
    <Dialog open={Boolean(series)} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        {series && <MacroSeriesDialogInner key={`${series.id}:${defaultRange}`} series={series} defaultRange={defaultRange} />}
      </DialogContent>
    </Dialog>
  );
}

function MacroSeriesDialogInner({
  series,
  defaultRange,
}: {
  series: { id: string; title: string };
  defaultRange: (typeof MACRO_RANGES)[number];
}) {
  const [range, setRange] = useState<(typeof MACRO_RANGES)[number]>(defaultRange);
  const url = `/api/business/v1/macro/series/${encodeURIComponent(series.id)}?range=${range}`;
  const feed = usePublicMarketFeed<MacroSeriesDetailResponse>(url);
  const detail = feed?.data;
  const hasCrossZero = Boolean(
    detail?.points.some(p => p.value < 0) && detail?.points.some(p => p.value > 0),
  );

  return (
    <>
      <DialogHeader>
        <DialogTitle>{detail?.series.titleZh ?? series.title ?? "宏观序列明细"}</DialogTitle>
        <DialogDescription>
          {detail
            ? `${detail.series.sourceName} · ${detail.series.sourceSeriesCode} · ${detail.series.seriesId} · ${detail.series.frequency}`
            : series.id}
        </DialogDescription>
      </DialogHeader>

      <div className="flex flex-wrap gap-1.5">
        {MACRO_RANGES.map(r => (
          <Button key={r} type="button" size="sm" variant={range === r ? "default" : "outline"} onClick={() => setRange(r)}>
            {r.toUpperCase()}
          </Button>
        ))}
      </div>

      {!feed && <p className="text-sm text-muted-foreground" role="status">正在加载历史序列…</p>}
      {feed?.failure && <p className="text-sm text-destructive" role="alert">读取序列失败。</p>}

      {detail && (
        <div className="flex flex-col gap-4">
          {detail.points.length > 0 && (
            <ChartContainer
              className="aspect-auto h-56 w-full"
              config={{ value: { label: detail.series.unit || "数值", color: "var(--primary)" } }}
            >
              <LineChart accessibilityLayer data={detail.points}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="date" minTickGap={24} />
                <YAxis width={52} domain={["auto", "auto"]} />
                {hasCrossZero && <ReferenceLine y={0} stroke="var(--muted-foreground)" strokeDasharray="3 3" />}
                <ChartTooltip content={<ChartTooltipContent />} />
                <Line type="monotone" dataKey="value" dot={false} stroke="var(--color-value)" strokeWidth={2} isAnimationActive={false} />
              </LineChart>
            </ChartContainer>
          )}
          <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-5 tabular-nums">
            <div><dt className="text-muted-foreground">区间最低</dt><dd className="font-semibold">{fmtMetric(detail.stats.min, detail.series.unit)}</dd></div>
            <div><dt className="text-muted-foreground">区间均值</dt><dd className="font-semibold">{fmtMetric(detail.stats.mean, detail.series.unit)}</dd></div>
            <div><dt className="text-muted-foreground">区间最高</dt><dd className="font-semibold">{fmtMetric(detail.stats.max, detail.series.unit)}</dd></div>
            <div><dt className="text-muted-foreground">3Y Z-Score</dt><dd className="font-semibold">{detail.stats.zScore3y != null ? detail.stats.zScore3y.toFixed(2) : "—"}</dd></div>
            <div><dt className="text-muted-foreground">3Y 分位</dt><dd className="font-semibold">{detail.stats.pctRank3y != null ? `${Math.round(detail.stats.pctRank3y)}%` : "—"}</dd></div>
          </dl>
          {safeHttps(detail.series.sourceUrl) && (
            <a href={safeHttps(detail.series.sourceUrl)} target="_blank" rel="noreferrer" className="text-xs underline">
              查看原始数据源（{detail.series.sourceName}）
            </a>
          )}
        </div>
      )}
    </>
  );
}
