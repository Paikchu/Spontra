import type { FindingRef, FindingSpan } from "../../../lib/findings-contract.ts";
import { LENS_ASPECT, type LensMark } from "../lens-contract.ts";
import type { CompiledAxis, CompiledChart, CompiledSeries } from "../lens-frame-contract.ts";
import type { ValueUnit } from "../../../lib/findings-runtime.ts";
import { formatFigure, periodLabel, tickLabel } from "./format.ts";
import { type Locale } from "../../../lib/locale.ts";

export type CompileResult = { chart: CompiledChart | null; errors: string[]; notes: string[] };

const TOKEN_VAR = {
  revenue: "var(--flow-revenue)", profit: "var(--flow-profit)", expense: "var(--flow-expense)", loss: "var(--loss)", up: "var(--up)", muted: "var(--muted-foreground)",
  "biz-0": "var(--biz-0)", "biz-1": "var(--biz-1)", "biz-2": "var(--biz-2)", "biz-3": "var(--biz-3)", "biz-4": "var(--biz-4)",
};

const STACKED = new Set(["stacked_bar", "stacked_area"]);
const FROM_ZERO = new Set(["bar", "area", "stacked_bar", "stacked_area", "waterfall", "diverging_bar"]);

/** Three round ticks spanning the domain, zero among them when the domain crosses it. */
function ticksFor(min: number, max: number): number[] {
  const span = max - min || Math.abs(max) || 1;
  const raw = span / 3, power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * power).find(s => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(Number(v.toFixed(12)));
  return out.length >= 2 ? out : [min, max];
}

function axisFor(series: CompiledSeries[], marks: LensMark[], refs: Map<string, FindingRef>, locale: Locale): { axis: CompiledAxis | null; error: string | null } {
  if (!series.length) return { axis: null, error: null };
  const units = [...new Set(series.map(s => s.unit))];
  if (units.length > 1) return { axis: null, error: `an axis mixes ${units.join(" and ")} series; put one of them on the other axis` };
  let min = Infinity, max = -Infinity;
  const fromZero = marks.some(m => FROM_ZERO.has(m.type) && m.series.some(id => series.some(s => s.id === id)));
  for (const m of marks) {
    const mine = m.series.map(id => series.find(s => s.id === id)).filter((s): s is CompiledSeries => !!s);
    if (!mine.length) continue;
    if (STACKED.has(m.type)) {
      for (let i = 0; i < (mine[0]?.values.length ?? 0); i++) {
        let up = 0, down = 0;
        for (const s of mine) { const v = s.values[i]; if (v == null) continue; if (v >= 0) up += v; else down += v; }
        min = Math.min(min, down); max = Math.max(max, up);
      }
    } else for (const s of mine) for (const v of s.values) {
      if (v == null) continue;
      min = Math.min(min, v); max = Math.max(max, v);
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { axis: null, error: null };
  if (fromZero) { min = Math.min(0, min); max = Math.max(0, max); }
  if (min === max) { const pad = Math.abs(min) || 1; min -= pad * 0.5; max += pad * 0.5; }
  // Lines float: a little headroom so the top point is not on the frame.
  if (!fromZero) { const pad = (max - min) * 0.12; min -= pad; max += pad; }
  const first = series[0]!, ref = refs.get(first.id);
  const ticks = ticksFor(min, max).map(value => ({ value, label: tickLabel(value, first.unit, first.currency, ref, locale) }));
  return { axis: { unit: first.unit, currency: first.currency, min: Math.min(min, ticks[0]?.value ?? min), max: Math.max(max, ticks.at(-1)?.value ?? max), ticks, zero: min < 0 && max > 0 }, error: null };
}

export type PointSeries = { id: string; label: string; unit: ValueUnit; currency: string | null; points: Array<{ end: string; label?: string; value: number }> };
/**
 * A chart of figures given point by point: a filing's own facts through its
 * earlier filings, or figures worked out from them. Time-series periods are sorted oldest first; categorical breakdowns
 * preserve their input order.
 */
export function compilePoints(chart: { id: string; title: string; aspect: keyof typeof LENS_ASPECT; span: FindingSpan; mark: "bar" | "line" | "stacked_bar" | "waterfall" | "diverging_bar"; series: PointSeries[] }, locale: Locale = "en"): CompileResult {
  const errors: string[] = [];
  const rawEnds = chart.series.flatMap(s => s.points.map(p => p.end));
  const categorical = chart.series.some(s => s.points.some(p => p.label || !/^\d{4}-\d{2}-\d{2}$/.test(p.end)));
  const ends = categorical ? [...new Set(rawEnds)] : [...new Set(rawEnds)].sort();
  const labelsByEnd = new Map<string, string>();
  for (const s of chart.series) for (const p of s.points) if (p.label && !labelsByEnd.has(p.end)) labelsByEnd.set(p.end, p.label);
  if (!chart.series.length) errors.push("a chart needs at least one series");
  if ((chart.mark === "waterfall" || chart.mark === "diverging_bar") && chart.series.length !== 1) errors.push(`a ${chart.mark} chart takes exactly one series`);
  if (chart.mark === "stacked_bar" && chart.series.length < 2) errors.push("a stacked_bar chart needs at least two series");
  if (ends.length < 2) errors.push("a chart needs at least two periods or categories");
  if (ends.length > 16) errors.push("a chart draws at most 16 periods or categories");
  if (new Set(chart.series.map(s => s.unit)).size > 1) errors.push(`the series are in different units (${[...new Set(chart.series.map(s => s.unit))].join(", ")}); draw one unit per chart`);
  if (errors.length) return { chart: null, errors, notes: [] };
  const tokens = ["biz-3", "biz-4", "biz-2", "biz-0", "biz-1"] as const;
  const series: CompiledSeries[] = chart.series.map((s, i) => {
    const at = new Map(s.points.map(p => [p.end, p.value]));
    const values = ends.map(end => at.get(end) ?? null);
    return { id: s.id, label: s.label, unit: s.unit, currency: s.currency, color: chart.series.length === 1 ? TOKEN_VAR.revenue : TOKEN_VAR[tokens[i % tokens.length]!], axis: "left", values, text: values.map(v => v == null ? null : formatFigure(v, s.unit, s.currency, undefined, locale)) };
  });
  const marks: LensMark[] = [{ type: chart.mark, series: series.map(s => s.id) }];
  const left = axisFor(series, marks, new Map(), locale);
  if (left.error || !left.axis) return { chart: null, errors: [left.error ?? "no value to draw"], notes: [] };
  const periods = ends.map((end, i) => ({
    end,
    label: labelsByEnd.get(end) ?? (/^\d{4}-\d{2}-\d{2}$/.test(end) ? periodLabel(end, chart.span, locale) : end),
    current: i === ends.length - 1,
  }));
  const latest = periods.length - 1;
  const focusPeriods = categorical || chart.mark === "diverging_bar" ? periods.map((_, i) => i) : [latest];
  return {
    chart: {
      id: chart.id, title: chart.title, subtitle: null, focus: { periods: focusPeriods, series: series.map(s => s.id) }, periodNote: null, aspect: chart.aspect, span: chart.span, periods, series,
      marks: marks.map(m => ({ type: m.type, series: m.series })), axes: { left: left.axis, right: null }, annotations: [], bands: [], periodLabels: periods.length > 8 ? "sparse" : "all", legend: series.length > 1 ? "top" : "none",
      summary: categorical
        ? `${chart.title}: ${periods.map((p, i) => `${p.label} ${series.map(s => s.text[i] ?? "not disclosed").join("/")}`).join("; ")}.`
        : `${chart.title} over ${periods.length} periods to ${periods[latest]!.label}: ${series.map(s => `${s.label} ${s.text[latest] ?? "not disclosed"}`).join("; ")}.`,
    }, errors: [], notes: [],
  };
}

/** Pixel height the host gives a chart cell of a given width; the audit estimates with the same rule. */
export const chartHeight = (width: number, aspect: keyof typeof LENS_ASPECT) => Math.max(200, Math.min(420, Math.round(width * LENS_ASPECT[aspect])));
