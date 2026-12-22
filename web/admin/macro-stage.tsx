import { useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, XAxis, YAxis } from "recharts";
import { Button } from "@/web/shared/ui/button";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/web/shared/ui/chart";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/web/shared/ui/dialog";
import type { MacroSeriesDetailResponse } from "@/src/agents/market/macro/contract";
import { fmtMacroMetric } from "./macro-monitor-charts";
import { safeHttps, usePublicMarketFeed } from "./market-research-common";

const MACRO_RANGES = ["1m", "3m", "1y", "3y"] as const;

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
            <div><dt className="text-muted-foreground">区间最低</dt><dd className="font-semibold">{fmtMacroMetric(detail.stats.min, detail.series.unit)}</dd></div>
            <div><dt className="text-muted-foreground">区间均值</dt><dd className="font-semibold">{fmtMacroMetric(detail.stats.mean, detail.series.unit)}</dd></div>
            <div><dt className="text-muted-foreground">区间最高</dt><dd className="font-semibold">{fmtMacroMetric(detail.stats.max, detail.series.unit)}</dd></div>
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
