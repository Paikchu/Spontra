import type { FindingRef, FindingSpan } from "../../../lib/findings-contract.ts";
import { LENS_ASPECT, type LensChart, type LensColorToken, type LensMark, type LensSeries } from "../lens-contract.ts";
import type { CompiledAxis, CompiledChart, CompiledSeries } from "../lens-frame-contract.ts";
import { refLabel, resolveEvidence, resolveRef, shiftPeriod, type FindingData, type ValueUnit } from "../../../lib/findings-runtime.ts";
import { ratioForm } from "../../../lib/highlights.ts";
import { formatDelta, formatFigure, formatResolved, periodLabel, tickLabel } from "./format.ts";
import { shortPeriod } from "../../../lib/locale.ts";
import { qoqLabel, yoyLabel, type Locale } from "../../../lib/locale.ts";

export type CompileOptions = {
  /** The page's colour for a reference (a business node's own hue); unset falls back to the design tokens by what the figure is. */
  colorOf?: (ref: FindingRef, index: number) => string | null;
  /**
   * The reader's language for every word and figure the compiler writes into the picture (values, ticks, period
   * labels, metric names, the summary). Errors and notes stay English: they are for the model. Defaults to "en".
   */
  locale?: Locale;
};
export type CompileResult = { chart: CompiledChart | null; errors: string[]; notes: string[] };

const TOKEN_VAR: Record<LensColorToken, string> = {
  revenue: "var(--flow-revenue)", profit: "var(--flow-profit)", expense: "var(--flow-expense)", loss: "var(--loss)", up: "var(--up)", muted: "var(--muted-foreground)",
  "biz-0": "var(--biz-0)", "biz-1": "var(--biz-1)", "biz-2": "var(--biz-2)", "biz-3": "var(--biz-3)", "biz-4": "var(--biz-4)",
};
const colorVar = (token: LensColorToken) => TOKEN_VAR[token];

/** Series colour follows what the figure is: revenue neutral, profit and cash generated teal, costs and capital spending amber. */
function defaultColor(ref: FindingRef, index: number): string {
  if ("ratio" in ref) return defaultColor(ref.ratio.numerator, index);
  if ("metric" in ref) return ref.metric === "revenue" ? TOKEN_VAR.revenue : ["gross", "operating", "pretax", "net"].includes(ref.metric) ? TOKEN_VAR.profit : TOKEN_VAR.expense;
  if ("capital" in ref) return ["operatingCashFlow", "cash", "equity", "rpo", "rpoNext12MonthsShare", "currentAssets", "receivables", "investments", "customerAdvances"].includes(ref.capital) ? TOKEN_VAR.profit : ["freeCashFlow", "totalAssets", "productive", "leaseAssets", "intangibles", "inventory"].includes(ref.capital) ? TOKEN_VAR["biz-1"] : ["debt", "leases", "payables", "deferredTax", "totalLiabilities", "currentLiabilities"].includes(ref.capital) ? TOKEN_VAR["biz-2"] : TOKEN_VAR.expense;
  if ("peer" in ref) return TOKEN_VAR.muted;
  if ("derived" in ref) return ["ebitda", "nopat", "incrementalReturn", "cashRunwayMonths", "debtDueCoverage", "nonCashCharges"].includes(ref.derived) ? TOKEN_VAR.profit : ["netDebt", "investedCapital", "averageInvestedCapital", "netExternalFunding", "interestExpense"].includes(ref.derived) ? TOKEN_VAR["biz-2"] : TOKEN_VAR.expense;
  if ("passageCell" in ref) return TOKEN_VAR["biz-3"];
  if ("rpoBucket" in ref) return TOKEN_VAR[(["biz-4", "biz-1", "biz-3", "biz-0"] as const)[ref.rpoBucket % 4]];
  return TOKEN_VAR[(["biz-3", "biz-4", "biz-2", "biz-0", "biz-1"] as const)[index % 5]];
}

/** Period ends a chart draws: `count` spans ending at the finding's report. */
export function chartPeriods(periodEnd: string, span: FindingSpan, count: number): string[] {
  const step = span === "quarter" ? -3 : -12;
  return Array.from({ length: count }, (_, i) => shiftPeriod(periodEnd, step * (count - 1 - i)));
}

const STACKED = new Set(["stacked_bar", "stacked_area"]);
const FROM_ZERO = new Set(["bar", "area", "stacked_bar", "stacked_area", "waterfall", "diverging_bar"]);

type Resolved = { value: number | null; text: string | null; unit: ValueUnit | null; currency: string | null };

function resolveSeries(data: FindingData, s: LensSeries, end: string, span: FindingSpan, locale: Locale): Resolved {
  const none: Resolved = { value: null, text: null, unit: null, currency: null };
  if (!s.transform || s.transform === "value") {
    const v = resolveRef(data, s.ref, end, span);
    return v ? { value: v.value, text: formatResolved(v, s.ref, locale), unit: v.unit, currency: v.currency } : none;
  }
  // A change is the evidence comparison the verifier makes: percent for amounts, points for rates, turns for multiples.
  const r = resolveEvidence(data, { ref: s.ref, periodEnd: end, span, compare: s.transform });
  if (!r || r.delta == null) return none;
  // An amount changes in percent, a rate in points (a margin written as a percentage scales by a hundred to match its text), a multiple in turns.
  const percentForm = r.current.unit === "ratio" && ratioForm(s.ref) === "percent";
  const unit: ValueUnit = r.current.unit === "USD" || r.current.unit === "per_share" || r.current.unit === "shares" ? "percent" : r.current.unit === "ratio" && !percentForm ? "ratio" : "points";
  return { value: percentForm ? r.delta * 100 : r.delta, text: formatDelta(r.delta, r.current.unit, s.ref, locale), unit, currency: null };
}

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

const periodIndex = (periods: string[], at: string): number => at === "first" ? 0 : at === "latest" ? periods.length - 1
  : periods.findIndex(end => Math.abs(Date.parse(end) - Date.parse(at)) <= 20 * 86_400_000);
const PLACEHOLDER = /\{(value|change|label|period)\}/g;

/**
 * Resolves every series of a chart against the data, fixes its scales and formats every figure the
 * frame will write. The result is the whole picture as JSON; the errors say what a model must change.
 */
export function compileChart(chart: LensChart, data: FindingData, periodEnd: string, options: CompileOptions = {}): CompileResult {
  const errors: string[] = [], notes: string[] = [];
  const locale = options.locale ?? "en", zh = locale === "zh-CN";
  const ends = chartPeriods(periodEnd, chart.span, chart.periods);
  const refs = new Map(chart.series.map(s => [s.id, s.ref]));
  const ids = new Set<string>();
  for (const s of chart.series) { if (ids.has(s.id)) errors.push(`series id ${s.id} is used twice`); ids.add(s.id); }
  for (const m of chart.marks) {
    for (const id of m.series) if (!ids.has(id)) errors.push(`mark ${m.type} names unknown series ${id}`);
    if (m.type === "waterfall" && m.series.length !== 1) errors.push("a waterfall draws exactly one series");
  }
  if (chart.periodNote && !ids.has(chart.periodNote)) errors.push(`periodNote names unknown series ${chart.periodNote}`);
  if (chart.periodNote && chart.marks.some(m => m.series.includes(chart.periodNote!))) errors.push(`periodNote ${chart.periodNote} is also drawn by a mark; a note series is written under the periods only`);
  for (const s of chart.series) if (s.id !== chart.periodNote && !chart.marks.some(m => m.series.includes(s.id))) errors.push(`series ${s.id} is not drawn by any mark`);
  for (const id of chart.focus?.series ?? []) if (!ids.has(id) || id === chart.periodNote) errors.push(`focus names series ${id}, which no mark draws`);
  if (errors.length) return { chart: null, errors, notes };

  const resolved = chart.series.map(s => ends.map(end => resolveSeries(data, s, end, chart.span, locale)));
  // Leading periods no series can answer are left out, so a short history does not open with empty slots.
  const lead = ends.findIndex((_, i) => resolved.some(r => r[i]!.value != null));
  if (lead < 0) { errors.push(`no series resolves at any of the ${chart.periods} ${chart.span} periods ending ${periodEnd}`); return { chart: null, errors, notes }; }
  const periods = ends.slice(lead).map((end, i, all) => ({ end, label: periodLabel(end, chart.span, locale), current: i === all.length - 1 }));
  const series: CompiledSeries[] = chart.series.map((s, i) => {
    const rows = resolved[i]!.slice(lead);
    const count = rows.filter(r => r.value != null).length;
    if (count === 0) errors.push(`series ${s.id} (${refLabel(data, s.ref)}) resolves nothing at ${chart.span} periods ending ${periodEnd}`);
    else if (count === 1 && periods.length > 1) notes.push(`series ${s.id} has one value in ${periods.length} periods`);
    const mark = chart.marks.find(m => m.series.includes(s.id)) ?? { type: "bar", series: [s.id] } as LensMark;
    const unit = rows.find(r => r.unit)?.unit ?? "USD";
    const named = s.label ?? refLabel(data, s.ref, locale);
    // Chinese joins 同比/环比 straight onto a Chinese label and after a space when the label ends in Latin text.
    const gap = zh && !/[A-Za-z0-9)]$/.test(named) ? "" : " ", suffix = s.transform === "yoy" ? gap + yoyLabel(locale) : s.transform === "qoq" ? gap + qoqLabel(locale) : "";
    return {
      id: s.id, label: named + suffix, unit, currency: rows.find(r => r.currency)?.currency ?? null,
      color: mark.color ? colorVar(mark.color) : options.colorOf?.(s.ref, i) ?? defaultColor(s.ref, i), axis: mark.axis ?? "left",
      values: rows.map(r => r.value), text: rows.map(r => r.text),
    };
  });
  if (errors.length) return { chart: null, errors, notes };
  for (const m of chart.marks.filter(m => STACKED.has(m.type))) {
    const units = new Set(m.series.map(id => series.find(s => s.id === id)!.unit));
    if (units.size > 1) errors.push(`${m.type} stacks series in different units (${[...units].join(", ")})`);
  }
  const drawn = series.filter(s => s.id !== chart.periodNote);
  const left = axisFor(drawn.filter(s => s.axis === "left"), chart.marks, refs, locale), right = axisFor(drawn.filter(s => s.axis === "right"), chart.marks, refs, locale);
  if (left.error) errors.push(`left ${left.error}`);
  if (right.error) errors.push(`right ${right.error}`);
  const annotations = (chart.annotations ?? []).flatMap(a => {
    const s = series.find(s => s.id === a.series);
    if (!s) { errors.push(`annotation names unknown series ${a.series}`); return []; }
    const i = periodIndex(periods.map(p => p.end), a.period);
    if (i < 0 || s.values[i] == null) { errors.push(`annotation on ${a.series} at ${a.period}: no value there`); return []; }
    const change = resolveEvidence(data, { ref: refs.get(s.id)!, periodEnd: periods[i]!.end, span: chart.span, compare: "yoy" }) ?? resolveEvidence(data, { ref: refs.get(s.id)!, periodEnd: periods[i]!.end, span: chart.span, compare: "qoq" });
    if (/\{change\}/.test(a.text) && (!change || change.delta == null)) { errors.push(`annotation on ${a.series} at ${a.period} asks for {change} but no comparison exists`); return []; }
    const residual = a.text.replace(PLACEHOLDER, "");
    if (/\d/.test(residual)) { errors.push(`annotation "${a.text}" states a figure; use {value} or {change}`); return []; }
    const text = a.text.replace(PLACEHOLDER, (_, key: string) => key === "value" ? s.text[i]! : key === "label" ? s.label : key === "period" ? periods[i]!.label : formatDelta(change!.delta!, change!.current.unit, refs.get(s.id), locale));
    return [{ series: s.id, period: i, text }];
  });
  const bands = (chart.bands ?? []).flatMap(b => {
    const from = periodIndex(periods.map(p => p.end), b.from), to = periodIndex(periods.map(p => p.end), b.to);
    if (from < 0 || to < 0 || from > to) { errors.push(`band ${b.from}–${b.to} does not fit the drawn periods`); return []; }
    return [{ from, to, label: b.label ?? null }];
  });
  const focusPeriods = [...new Set((chart.focus?.periods ?? ["latest"]).map(at => {
    const i = periodIndex(periods.map(p => p.end), at);
    if (i < 0) errors.push(`focus period ${at} is not among the drawn periods`);
    return i;
  }))].filter(i => i >= 0).sort((a, b) => a - b);
  if (errors.length) return { chart: null, errors, notes };
  const latest = periods.length - 1;
  const summary = zh
    ? `${chart.title ?? series.map(s => s.label).join("、")}，截至 ${shortPeriod(periods[latest]!.end)} 的 ${periods.length} 个${chart.span === "quarter" ? "季度" : "财年"}：${series.map(s => `${s.label} ${s.text[latest] ?? "未披露"}`).join("；")}。`
    : `${chart.title ?? series.map(s => s.label).join(", ")} over ${periods.length} ${chart.span === "quarter" ? "quarters" : "fiscal years"} to ${periods[latest]!.label}: ${series.map(s => `${s.label} ${s.text[latest] ?? "not disclosed"}`).join("; ")}.`;
  return {
    chart: {
      id: chart.id, title: chart.title ?? null, subtitle: chart.subtitle ?? null,
      focus: { periods: focusPeriods, series: chart.focus?.series ?? drawn.map(s => s.id) }, periodNote: chart.periodNote ?? null, aspect: chart.aspect, span: chart.span, periods, series, marks: chart.marks.map(m => ({ type: m.type, series: m.series })),
      axes: { left: left.axis, right: right.axis }, annotations, bands, periodLabels: chart.periodLabels ?? "all", legend: chart.legend ?? (drawn.length > 1 ? "top" : "none"), summary,
    }, errors, notes,
  };
}

export type PointSeries = { id: string; label: string; unit: ValueUnit; currency: string | null; points: Array<{ end: string; label?: string; value: number }> };
/**
 * A chart of figures given point by point (docs/filing-analysis-optimization.md §4.5): a filing's own facts through its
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
