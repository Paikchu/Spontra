import { getSecFundamentals } from "../../../foundation/financials/fundamentals/sec-fundamentals.ts";
import { FUNDAMENTAL_METRIC_LABEL_ZH } from "../../../foundation/financials/fundamental-metric-catalog.ts";
import type {
  FundamentalMetricKey,
  PublicFundamentalsResponse,
} from "../../../foundation/financials/fundamentals-contract.ts";
import { validData, type VisualData } from "./visual-spec.ts";

const missing = /^(?:[-—–]|N\/A|null|缺失)?$/i;
const number = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))([%％]?)$/;
function periodOrder(s: string): number | null {
  const quarter = /^(\d{4})[ 年-]?Q([1-4])$/i.exec(s);
  if (quarter) return Date.UTC(+quarter[1]!, (+quarter[2]! - 1) * 3);
  if (/^\d{4}(?:-\d\d(?:-\d\d)?)?$/.test(s)) {
    const date = Date.parse(s);
    if (Number.isFinite(date) && new Date(date).toISOString().startsWith(s)) return date;
  }
  const simple = /^Q([1-4])$/i.exec(s);
  return simple ? Number(simple[1]) : null;
}

// Only literal, rectangular numbers from the user's current turn. Never scrape
// a model answer, a web page, Markdown report prose or arbitrary tool output.
export function pastedTable(text: string): VisualData | undefined {
  const lines = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const header = lines.findIndex((line, i) => {
    const delimiter = ["|", "\t", ",", "，"].find((c) => line.includes(c));
    return (
      delimiter &&
      !/[。？?！!]/.test(line) &&
      lines[i + 1]?.includes(delimiter) &&
      lines[i + 2]?.includes(delimiter) &&
      line.split(delimiter).length === lines[i + 1]?.split(delimiter).length
    );
  });
  if (header < 0) return;
  const first = lines[header]!;
  const separator = first.includes("|") ? "|" : first.includes("\t") ? "\t" : first.includes(",") ? "," : "，";
  const cells = (s: string) =>
    (separator === "|" ? s.replace(/^\||\|$/g, "") : s).split(separator).map((v) => v.trim());
  const [key, ...names] = cells(first);
  if (!key || !names.length || names.length > 3 || !names.every((name) => name && !number.test(name))) return;
  const columns = names.map((header) => {
    const parts = /^(.+?)[（(]([^()（）]{1,14})[）)]$/.exec(header);
    return { name: parts?.[1]?.trim() || header, unit: (parts?.[2]?.trim() ?? "").replace("％", "%") };
  });
  const observed = columns.map(() => new Set<string>());
  const rows: VisualData["rows"] = [];
  for (let i = header + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.includes(separator)) {
      if (rows.length && lines.slice(i + 1).some((s) => s.includes(separator))) return;
      break;
    }
    const parts = cells(line);
    if (!rows.length && separator === "|" && parts.every((v) => /^:?-{2,}:?$/.test(v))) continue;
    const label = parts.shift();
    if (!label || parts.length !== names.length || rows.length >= 48) return;
    const values: (number | null)[] = [];
    for (const [i, raw] of parts.entries()) {
      if (missing.test(raw)) {
        values.push(null);
        continue;
      }
      const match = number.exec(raw);
      if (!match) return;
      const suffix = match[2] ? "%" : "";
      if (suffix && columns[i]!.unit && columns[i]!.unit !== suffix) return;
      observed[i]!.add(suffix || columns[i]!.unit);
      values.push(Number(match[1]));
    }
    rows.push({ label, values });
  }
  if (observed.some((set) => set.size !== 1)) return;
  columns.forEach((c, i) => {
    c.unit = [...observed[i]!][0]!;
  });
  const order = rows.map((r) => periodOrder(r.label));
  const time = order.every((n) => n != null);
  if (time && order.some((n, i) => i && n! <= order[i - 1]!)) return;
  const data: VisualData = {
    title: columns.map((c) => c.name).join(" / "),
    axis: time ? "time" : "category",
    key,
    columns,
    rows,
  };
  return validData(data) ? data : undefined;
}

export async function quarterlyData(
  db: D1Database,
  symbols: string[],
  metrics: FundamentalMetricKey[],
  count: number,
) {
  const reports = await Promise.all(
    symbols.map((ticker) =>
      getSecFundamentals(db, {
        ticker,
        metricKeys: [...new Set(["total_revenue" as const, ...metrics])],
        periodCount: count,
      }).catch(() => null),
    ),
  );
  const ready = reports.filter((r): r is PublicFundamentalsResponse => r?.status === "ready");
  const tables: VisualData[] = [];
  if (ready.length === symbols.length) {
    for (const metric of metrics) {
      const series = ready.map((r) => r.series.find((s) => s.metricKey === metric));
      if (
        series.some(
          (s) =>
            !s?.available ||
            !s.unit ||
            s.unit !== series[0]?.unit ||
            (s.currency !== series[0]?.currency && s.unitFamily !== "percent"),
        )
      )
        continue;
      // Preserve real closing dates. Only align issuer periods ending in the same month.
      const byMonth = series.map((s) => new Map(s!.points.map((p) => [p.periodEnd.slice(0, 7), p])));
      const months = [...new Set(byMonth.flatMap((m) => [...m.keys()]))].sort().slice(-count);
      const rows = months.map((month) => ({
        label: month,
        values: byMonth.map((m) => {
          const point = m.get(month);
          return !point ||
            point.missing ||
            !point.valueDecimal?.trim() ||
            !Number.isFinite(Number(point.valueDecimal))
            ? null
            : Number(Number(point.valueDecimal).toPrecision(12));
        }),
      }));
      const title = FUNDAMENTAL_METRIC_LABEL_ZH[metric];
      const data: VisualData = {
        title,
        axis: "time",
        key: "季末",
        columns: symbols.map((name) => ({ name, unit: series[0]!.unit })),
        rows,
      };
      if (
        validData(data) &&
        (symbols.length === 1 || rows.filter((r) => r.values.every((v) => v != null)).length >= 2)
      )
        tables.push(data);
    }
  }
  // Keep source dates available for the answer. The renderer only receives
  // projected cells, not filing identifiers or entire research documents.
  const results = reports.map((r, i) => ({
    ticker: symbols[i],
    status: r?.status ?? "unavailable",
    stale: r?.stale,
    source: r?.source,
    series: r?.series
      .filter((s) => metrics.includes(s.metricKey))
      .map((s) => ({
        metric: s.metricKey,
        name: FUNDAMENTAL_METRIC_LABEL_ZH[s.metricKey],
        unit: s.unit,
        available: s.available,
        points: s.points
          .slice(-count)
          .map((p) => ({ end: p.periodEnd, value: p.valueDecimal, source: p.sourceAccession })),
      })),
  }));
  return { tables, results };
}
