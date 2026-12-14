import { useMemo } from "react";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import type { MacroYieldCurvePoint } from "@/src/agents/market/macro/contract";
import { ChartContainer, ChartTooltip } from "@/web/shared/ui/chart";

const FREQUENCY_LABEL_ZH: Record<string, string> = {
  daily: "日频",
  weekly: "周频",
  monthly: "月频",
  quarterly: "季频",
};

const FREQUENCY_SHORT_CODE: Record<string, string> = {
  daily: "D",
  weekly: "W",
  monthly: "M",
  quarterly: "Q",
};

export function frequencyLabelZh(freq: string): string {
  return FREQUENCY_LABEL_ZH[freq] ?? freq;
}

export function frequencyShortCode(freq: string): string {
  return FREQUENCY_SHORT_CODE[freq] ?? freq.slice(0, 1).toUpperCase();
}

export function fmtMacroMetric(value: number | null | undefined, unit: string): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (unit === "%") return `${value.toFixed(2)}%`;
  if (unit === "bps") return `${Math.round(value)} bps`;
  if (unit === "USD Bn") return Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(2)}T` : `${value.toFixed(1)}B`;
  if (unit === "T USD") return `${value.toFixed(2)}T`;
  if (unit === "T EUR") return `€${value.toFixed(2)}T`;
  if (unit === "T JPY") return `¥${value.toFixed(1)}T`;
  if (unit === "contracts") return `${Math.round(value).toLocaleString("en-US")}`;
  if (unit === "ratio" || unit === "x") return `${value.toFixed(2)}x`;
  if (unit === "net %") return `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
  if (unit === "pp") return `${value.toFixed(2)} pp`;
  if (unit === "k") return `${Math.round(value).toLocaleString("en-US")}k`;
  if (unit === "USD") return `$${value.toFixed(2)}`;
  if (unit === "JPY") return `${value.toFixed(2)} JPY`;
  return `${value.toFixed(2)}${unit ? ` ${unit}` : ""}`;
}

export function fmtMacroSignedDelta(value: number | null | undefined, unit: string): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : "";
  if (unit === "%") return `${sign}${value.toFixed(2)}pp`;
  if (unit === "bps") return `${sign}${Math.round(value)} bps`;
  if (unit === "USD Bn") return `${sign}${Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(2)}T` : `${value.toFixed(1)}B`}`;
  if (unit === "T USD") return `${sign}${value.toFixed(2)}T`;
  if (unit === "T EUR") return `${sign}€${value.toFixed(2)}T`;
  if (unit === "T JPY") return `${sign}¥${value.toFixed(1)}T`;
  if (unit === "contracts") return `${sign}${Math.round(value).toLocaleString("en-US")}`;
  if (unit === "ratio" || unit === "x") return `${sign}${value.toFixed(2)}x`;
  if (unit === "net %") return `${sign}${value.toFixed(1)}pp`;
  if (unit === "pp") return `${sign}${value.toFixed(2)} pp`;
  if (unit === "k") return `${sign}${Math.round(value).toLocaleString("en-US")}k`;
  if (unit === "USD") return `${sign}$${value.toFixed(2)}`;
  if (unit === "JPY") return `${sign}${value.toFixed(2)} JPY`;
  return `${sign}${value.toFixed(2)}${unit ? ` ${unit}` : ""}`;
}

export function deltaDirectionClass(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value) || value === 0) return "text-[var(--bbg-muted)]";
  return value > 0 ? "text-[var(--bbg-up)]" : "text-[var(--bbg-down)]";
}

export function SeriesSparkline({
  points,
  title,
}: {
  points: Array<{ date: string; value: number }>;
  title: string;
}) {
  const geo = useMemo(() => {
    if (points.length < 2) return null;
    const w = 92;
    const h = 26;
    const pad = 2;
    const vals = points.map(p => p.value);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = Math.max(max - min, 1e-4);
    const path = points
      .map((p, idx) => {
        const x = pad + (idx / (points.length - 1)) * (w - pad * 2);
        const y = pad + (1 - (p.value - min) / span) * (h - pad * 2);
        return `${idx === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
    const zeroY = min < 0 && max > 0 ? pad + (1 - (0 - min) / span) * (h - pad * 2) : null;
    return { w, h, path, zeroY };
  }, [points]);

  if (!geo) {
    return <span className="bbg-mono text-[11px] text-[var(--bbg-muted)]">—</span>;
  }

  return (
    <svg
      width={geo.w}
      height={geo.h}
      viewBox={`0 0 ${geo.w} ${geo.h}`}
      role="img"
      aria-label={`${title} 迷你走势`}
      className="inline-block shrink-0"
    >
      {geo.zeroY !== null && (
        <line x1={2} y1={geo.zeroY} x2={geo.w - 2} y2={geo.zeroY} stroke="var(--bbg-border-strong)" strokeWidth="0.8" strokeDasharray="2 2" />
      )}
      <path d={geo.path} fill="none" stroke="var(--bbg-cyan)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

type CurveChartRow = {
  tenor: string;
  label: string;
  currentYield: number;
  compareYield: number | null;
  diffBps: number | null;
};

function YieldCurveTooltip({
  active,
  payload,
  currentDate,
  compareLabel,
}: {
  active?: boolean;
  payload?: ReadonlyArray<{ payload?: CurveChartRow }>;
  currentDate: string | null;
  compareLabel: string | null;
}) {
  if (!active || !payload?.length) return null;
  const row = payload[0]?.payload;
  if (!row) return null;

  return (
    <div className="bbg-panel bbg-mono grid min-w-44 gap-1 px-2.5 py-2 text-[11px] shadow-lg">
      <div className="flex items-center justify-between border-b border-[var(--bbg-border)] pb-1 font-semibold text-[var(--bbg-amber)]">
        <span>UST {row.label}</span>
        <span>{row.currentYield.toFixed(2)}%</span>
      </div>
      <div className="flex items-center justify-between text-[var(--bbg-ink)]">
        <span className="flex items-center gap-1.5">
          <span className="inline-block size-2 rounded-full bg-[var(--bbg-cyan)]" />
          {currentDate ?? "当前"}
        </span>
        <span>{row.currentYield.toFixed(2)}%</span>
      </div>
      {row.compareYield != null && (
        <div className="flex items-center justify-between text-[var(--bbg-muted)]">
          <span className="flex items-center gap-1.5">
            <span className="inline-block size-2 rounded-full bg-[var(--bbg-amber)]" />
            {compareLabel ?? "基准"}
          </span>
          <span>{row.compareYield.toFixed(2)}%</span>
        </div>
      )}
      {row.diffBps != null && (
        <div className="flex items-center justify-between border-t border-[var(--bbg-border)] pt-1">
          <span className="text-[var(--bbg-muted)]">利差变化</span>
          <span className={deltaDirectionClass(row.diffBps)}>
            {row.diffBps > 0 ? "+" : ""}
            {row.diffBps.toFixed(1)} bps
          </span>
        </div>
      )}
    </div>
  );
}

export function YieldCurveTerminalChart({
  currentPoints,
  currentDate,
  comparePoints = [],
  compareLabel = null,
}: {
  currentPoints: MacroYieldCurvePoint[];
  currentDate: string | null;
  comparePoints?: MacroYieldCurvePoint[];
  compareLabel?: string | null;
}) {
  const merged = useMemo<CurveChartRow[]>(() => {
    const compareMap = new Map(comparePoints.map(p => [p.tenor, p.yieldPct]));
    return currentPoints.map(p => {
      const prev = compareMap.get(p.tenor) ?? null;
      const diffBps = prev != null ? (p.yieldPct - prev) * 100 : null;
      return {
        tenor: p.tenor,
        label: p.label,
        currentYield: p.yieldPct,
        compareYield: prev,
        diffBps,
      };
    });
  }, [currentPoints, comparePoints]);

  if (!merged.length) {
    return (
      <div className="bbg-well flex h-52 items-center justify-center text-xs text-[var(--bbg-muted)]">
        暂无美债收益率曲线点位
      </div>
    );
  }

  const hasCompare = merged.some(r => r.compareYield != null);

  return (
    <ChartContainer
      className="aspect-auto h-52 w-full"
      config={{
        currentYield: { label: currentDate ?? "当前曲线", color: "var(--bbg-cyan)" },
        compareYield: { label: compareLabel ?? "历史基准", color: "var(--bbg-amber)" },
      }}
    >
      <LineChart accessibilityLayer data={merged} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
        <CartesianGrid stroke="var(--bbg-grid)" vertical={false} />
        <XAxis
          dataKey="label"
          tick={{ fill: "var(--bbg-muted)", fontSize: 11 }}
          axisLine={{ stroke: "var(--bbg-border)" }}
          tickLine={false}
        />
        <YAxis
          width={48}
          domain={["auto", "auto"]}
          tick={{ fill: "var(--bbg-muted)", fontSize: 11 }}
          axisLine={false}
          tickLine={false}
          tickFormatter={v => `${Number(v).toFixed(2)}%`}
        />
        <ChartTooltip
          content={<YieldCurveTooltip currentDate={currentDate} compareLabel={compareLabel} />}
        />
        {hasCompare && (
          <Line
            type="monotone"
            dataKey="compareYield"
            stroke="var(--bbg-amber)"
            strokeWidth={1.6}
            strokeDasharray="4 3"
            dot={{ r: 2.5, fill: "var(--bbg-amber)", strokeWidth: 0 }}
            activeDot={{ r: 4, fill: "var(--bbg-amber)" }}
            isAnimationActive={false}
          />
        )}
        <Line
          type="monotone"
          dataKey="currentYield"
          stroke="var(--bbg-cyan)"
          strokeWidth={2.2}
          dot={{ r: 3.5, fill: "var(--bbg-cyan)", stroke: "var(--bbg-panel)", strokeWidth: 1 }}
          activeDot={{ r: 5, fill: "var(--bbg-amber)" }}
          isAnimationActive={false}
        />
      </LineChart>
    </ChartContainer>
  );
}
