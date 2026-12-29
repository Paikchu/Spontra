import { useId, useSyncExternalStore } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceLine,
  XAxis,
  YAxis,
} from "recharts";
import { ChartContainer } from "../../web/shared/ui/chart";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../web/shared/ui/table";
import { Progress } from "../../web/shared/ui/progress";
import type { VisualData, VisualWidget } from "../../src/agents/user/chat/visual-spec";

const colors = [
  "var(--ocean)",
  "var(--amber)",
  "var(--blue)",
  "var(--green)",
  "var(--slate)",
  "var(--neutral)",
];
function onResize(update: () => void) {
  window.addEventListener("resize", update);
  return () => window.removeEventListener("resize", update);
}
const viewport = () => window.innerWidth;
const decimal = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const tiny = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 3 });
function number(n: number, compact = false) {
  if (compact && Math.abs(n) >= 10000) {
    const [base, suffix] =
      Math.abs(n) >= 1e12 ? [1e12, "万亿"] : Math.abs(n) >= 1e8 ? [1e8, "亿"] : [1e4, "万"];
    return decimal.format(n / Number(base)) + String(suffix);
  }
  return (n !== 0 && Math.abs(n) < 0.01 ? tiny : decimal).format(n).replace(/^-/, "−");
}

function value(n: number | null | undefined, unit: string) {
  if (n == null) return "—";
  return number(n, Math.abs(n) >= 1000000) + (unit === "%" ? "%" : "");
}

function caption(column: VisualData["columns"][number]) {
  return column.name + (column.unit && column.unit !== "%" ? "（" + column.unit + "）" : "");
}

function DataTable({ data }: { data: VisualData }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead style={{ width: data.axis === "category" ? "36%" : "29%" }}>{data.key}</TableHead>
          {data.columns.map((c) => (
            <TableHead key={c.name} className="text-right">
              {c.name}
              {c.unit && c.unit !== "%" && <small>{c.unit}</small>}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {data.rows.map((row) => (
          <TableRow key={row.label}>
            <TableCell>{row.label}</TableCell>
            {row.values.map((v, i) => (
              <TableCell key={data.columns[i]!.name} className="text-right">
                {value(v, data.columns[i]!.unit)}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function Readings({ data }: { data: VisualData }) {
  const column = data.columns[0]!;
  return (
    <div className="readings">
      {data.rows.map((r) => (
        <div key={r.label}>
          <span>{r.label}</span>
          <strong>
            {value(r.values[0], column.unit)}
            {column.unit !== "%" && " " + column.unit}
          </strong>
        </div>
      ))}
    </div>
  );
}

function Shares({ data }: { data: VisualData }) {
  const rows = data.rows.map((r) => ({ name: r.label, value: r.values[0]! }));
  const biggest = rows.reduce((a, b) => (a.value > b.value ? a : b));
  return (
    <div className="shares">
      <div className="wheel">
        <ChartContainer config={{}} className="aspect-square w-full">
          <PieChart accessibilityLayer={false}>
            <Pie
              data={rows}
              dataKey="value"
              innerRadius="71%"
              outerRadius="98%"
              startAngle={90}
              endAngle={-270}
              stroke="var(--card)"
              strokeWidth={3}
              cornerRadius={3}
              paddingAngle={0}
              isAnimationActive={false}
            >
              {rows.map((r, i) => (
                <Cell key={r.name} fill={colors[i]} />
              ))}
            </Pie>
          </PieChart>
        </ChartContainer>
        <div className="center">
          <strong>{number(biggest.value)}%</strong>
        </div>
      </div>
      <div className="share-labels">
        {rows.map((row, i) => (
          <div key={row.name} className="legend-row">
            <i style={{ background: colors[i] }} />
            <span>{row.name}</span>
            <b>{number(row.value)}%</b>
          </div>
        ))}
      </div>
    </div>
  );
}

function FractionLines({ data }: { data: VisualData }) {
  return (
    <div className="fractions">
      {data.rows.map((r) => (
        <div key={r.label}>
          <div className="legend-row">
            <span>{r.label}</span>
            <b>{number(r.values[0]!)}%</b>
          </div>
          <Progress value={r.values[0]} className="h-2" />
        </div>
      ))}
    </div>
  );
}

// Horizontal category bars share a true zero, including short positions and P&L.
// Values remain readable without tooltips or gesture recognizers.
function Categories({ data, inlineUnit }: { data: VisualData; inlineUnit: boolean }) {
  const values = data.rows.flatMap((r) => r.values).filter((v): v is number => v !== null);
  const low = Math.min(0, ...values),
    high = Math.max(0, ...values);
  const position = (v: number) => (100 * (v - low)) / (high - low || 1);
  const origin = position(0);
  const col = data.columns[0]!;
  return (
    <div className="categories">
      {data.rows.map((r) => (
        <div className="category" key={r.label}>
          <div className="label-row">
            <span>{r.label}</span>
            <div>
              {r.values.map((v, i) => (
                <b
                  key={i}
                  style={{ color: v != null && v < 0 && r.values.length === 1 ? "var(--loss)" : colors[i] }}
                >
                  {value(v, col.unit)}
                  {inlineUnit && col.unit && col.unit !== "%" ? " " + col.unit : null}
                </b>
              ))}
            </div>
          </div>
          {r.values.map((v, i) => {
            const end = position(v!);
            return (
              <div key={i} className="track">
                <i
                  style={{
                    left: Math.min(origin, end) + "%",
                    width: Math.abs(end - origin) + "%",
                    background: v! < 0 && r.values.length === 1 ? "var(--loss)" : colors[i],
                  }}
                />
                {low < 0 && high > 0 && <span style={{ left: origin + "%" }} />}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function axisLabel(label: string) {
  if (/^\d{4}-\d{2}(-\d{2})?$/.test(label)) return label.slice(2).replaceAll("-", ".");
  return label.length > 9 ? label.slice(0, 8) + "…" : label;
}

function barScale(min: number, max: number) {
  const bottom = Math.min(min, 0),
    top = Math.max(max, 0);
  if (bottom === top) return { domain: [0, 1], ticks: [0, 1] };
  const width = Math.max((top - bottom) / 4, 1e-15),
    scale = Math.pow(10, Math.floor(Math.log10(width)));
  const step = scale * ([1, 2, 2.5, 5, 10].find((v) => v * scale >= width) ?? 10);
  const low = Math.floor(bottom / step),
    high = Math.ceil(top / step);
  const ticks = Array.from({ length: high - low + 1 }, (_, i) => Number(((low + i) * step).toPrecision(8)));
  return { domain: [ticks[0]!, ticks.at(-1)!], ticks };
}

function Graph({ data, kind }: { data: VisualData; kind: VisualWidget }) {
  const id = useId().replaceAll(":", "");
  const points = data.rows.map((r) => ({
    label: r.label,
    ...Object.fromEntries(r.values.map((v, i) => ["v" + i, v])),
  }));
  const bars = kind === "BarChart";
  const numbers = data.rows.flatMap((r) => r.values).filter((v): v is number => v !== null);
  const min = Math.min(...numbers),
    max = Math.max(...numbers);
  const ends = [number(min, true), number(max, true)];
  const tick = { fill: "var(--muted-foreground)", fontSize: 11 };
  const width = useSyncExternalStore(onResize, viewport);
  const labelWidth = Math.ceil(
    Math.max(
      ...points.map((p) =>
        Array.from(axisLabel(p.label)).reduce((w, c) => w + (/[^\x00-\x7f]/.test(c) ? 11 : 6.7), 0),
      ),
    ),
  );
  const yWidth = Math.min(94, Math.max(40, Math.max(...ends.map((v) => v.length)) * 7 + 20));
  // Recharts centers the tick on the point. Leave half a label at both
  // ends instead of clipping the first year in a narrow phone bubble.
  const left = Math.max(6, Math.ceil(labelWidth / 2) + 3);
  const space = Math.max(width - 28 - left - yWidth - 6, 120);
  const capacity = Math.max(2, Math.floor(space / (labelWidth + 5)) + (bars ? 0 : 1));
  const n = points.length <= capacity ? points.length : Math.min(4, capacity);
  const ticks = Array.from(
    { length: n },
    (_, i) => points[Math.round((i * (points.length - 1)) / (n - 1))]!.label,
  );
  const bounds = bars ? barScale(min, max) : null;
  const unit = data.columns[0]!.unit;
  const axis = (
    <>
      <CartesianGrid vertical={false} stroke="var(--border)" strokeDasharray="3 4" />
      <XAxis
        dataKey="label"
        tick={tick}
        tickMargin={8}
        tickLine={false}
        axisLine={false}
        height={28}
        ticks={ticks}
        tickFormatter={axisLabel}
        minTickGap={5}
        interval={0}
      />
      <YAxis
        orientation="right"
        tickLine={false}
        axisLine={false}
        tick={tick}
        tickCount={4}
        width={yWidth}
        domain={bounds?.domain ?? ["auto", "auto"]}
        ticks={bounds?.ticks}
        tickFormatter={(v) => number(v, true) + (unit === "%" ? "%" : "")}
      />
      {min < 0 && max > 0 && <ReferenceLine y={0} stroke="var(--muted-foreground)" />}
    </>
  );
  const config = Object.fromEntries(data.columns.map((c, i) => ["v" + i, { label: c.name, color: colors[i] }]));
  const opt = { data: points, accessibilityLayer: false, margin: { top: 8, bottom: 1, left, right: 3 } };
  return (
    <ChartContainer className="h-[182px] w-full" config={config}>
      {bars ? (
        <BarChart {...opt}>
          {axis}
          {data.columns.map((c, i) => (
            <Bar
              dataKey={"v" + i}
              key={c.name}
              fill={colors[i]}
              radius={4}
              maxBarSize={38}
              isAnimationActive={false}
            >
              {points.map((_, j) => (
                <Cell
                  key={j}
                  fill={data.columns.length === 1 && data.rows[j]!.values[0]! < 0 ? "var(--loss)" : colors[i]}
                />
              ))}
            </Bar>
          ))}
        </BarChart>
      ) : kind === "AreaChart" ? (
        <AreaChart {...opt}>
          {axis}
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={colors[0]} stopOpacity={0.25} />
              <stop offset="100%" stopColor={colors[0]} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <Area
            dataKey="v0"
            type="linear"
            baseValue="dataMin"
            fill={"url(#" + id + ")"}
            stroke={colors[0]}
            strokeWidth={2.4}
            isAnimationActive={false}
            connectNulls={false}
            activeDot={false}
          />
        </AreaChart>
      ) : (
        <LineChart {...opt}>
          {axis}
          {data.columns.map((c, i) => (
            <Line
              key={c.name}
              type="linear"
              dataKey={"v" + i}
              stroke={colors[i]}
              strokeWidth={2.4}
              dot={
                points.length <= 12
                  ? { r: 3.2, fill: colors[i], stroke: "var(--card)", strokeWidth: 1.1 }
                  : false
              }
              activeDot={false}
              isAnimationActive={false}
              connectNulls={false}
            />
          ))}
        </LineChart>
      )}
    </ChartContainer>
  );
}

export function Plot({ data, kind }: { data: VisualData; kind: VisualWidget }) {
  if (kind === "Table") return <DataTable data={data} />;
  if (kind === "MetricPair") return <Readings data={data} />;
  if (kind === "DonutChart") return <Shares data={data} />;
  if (kind === "Progress") return <FractionLines data={data} />;
  const category = kind === "BarChart" && data.axis === "category";
  const col = data.columns[0]!;
  const legend =
    data.columns.length > 1 ||
    (col.name !== data.title &&
      col.name !== "数值" &&
      col.name !== "收益率" &&
      !data.title.endsWith(" · " + col.name));
  return (
    <>
      {legend ? (
        <div className="legend">
          {data.columns.map((c, i) => (
            <span key={c.name}>
              <i style={{ background: colors[i] }} />
              {caption(c)}
            </span>
          ))}
        </div>
      ) : !category && col.unit && col.unit !== "%" ? (
        <div className="unit">{col.unit}</div>
      ) : null}
      {category ? <Categories data={data} inlineUnit={!legend} /> : <Graph data={data} kind={kind} />}
    </>
  );
}
