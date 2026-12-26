import { useEffect, useState } from "react";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import type { MacroSeriesDetailResponse, MacroSeriesPointsRange } from "@/src/foundation/macro/contract";
import { ChartContainer, ChartTooltip } from "@/web/shared/ui/chart";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/web/shared/ui/dialog";
import { Button } from "@/web/shared/ui/button";

const RANGES: MacroSeriesPointsRange[] = ["1m", "3m", "1y", "3y"];

export function MacroSeriesDialog({
  series,
  onClose,
}: {
  series: { id: string; title: string } | null;
  onClose: () => void;
}) {
  const [range, setRange] = useState<MacroSeriesPointsRange>("1y");
  const [detail, setDetail] = useState<MacroSeriesDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!series) return;
    const ctrl = new AbortController();
    let active = true;
    Promise.resolve()
      .then(() => {
        if (!active) return null;
        setLoading(true);
        return fetch(`/api/business/v1/macro/series/${encodeURIComponent(series.id)}?range=${range}`, { signal: ctrl.signal });
      })
      .then((r) => (r && r.ok ? (r.json() as Promise<MacroSeriesDetailResponse>) : null))
      .then((data) => { if (active) setDetail(data); })
      .catch(() => { if (active) setDetail(null); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; ctrl.abort(); };
  }, [series, range]);

  return (
    <Dialog open={Boolean(series)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>{series?.title ?? "宏观指标"}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          {RANGES.map((r) => (
            <Button
              key={r}
              type="button"
              size="sm"
              variant={range === r ? "default" : "outline"}
              onClick={() => setRange(r)}
            >
              {r.toUpperCase()}
            </Button>
          ))}
        </div>
        {loading ? (
          <p className="py-12 text-center text-sm text-muted-foreground">正在加载历史序列…</p>
        ) : !detail?.points?.length ? (
          <p className="py-12 text-center text-sm text-muted-foreground">暂无该区间数据</p>
        ) : (
          <div className="h-72 w-full">
            <ChartContainer config={{ value: { label: detail.series.titleZh || detail.series.seriesId, color: "var(--chart-1)" } }} className="h-full w-full">
              <LineChart data={detail.points}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 11 }} minTickGap={32} />
                <YAxis tick={{ fontSize: 11 }} width={56} domain={["auto", "auto"]} />
                <ChartTooltip />
                <Line type="monotone" dataKey="value" stroke="var(--chart-1)" dot={false} strokeWidth={2} />
              </LineChart>
            </ChartContainer>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
