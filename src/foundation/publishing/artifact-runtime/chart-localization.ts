import type { ArtifactChart, ArtifactDiagram } from "../artifact-contract.ts";
import type { CompiledAxis, CompiledChart, CompiledSeries } from "../lens-frame-contract.ts";
import { currencyName } from "../../../lib/locale.ts";
import { arithmeticUnit } from "../../../lib/computed-units.ts";
import { chartHeight } from "../lens/compile.ts";
import { formatFigure, periodLabel, tickLabel } from "../lens/format.ts";
import { renderChartSvg } from "../lens/render.ts";
import { nodeText, parseHtml } from "./html.ts";

export type ChartTranslationUnit = { id: string; text: string };
type SvgText = { id: string; from: number; to: number; text: string };
const key = (chart: ArtifactChart, field: string) => `chart:${chart.id}:${field}`;
const english = (text: string) => /[A-Za-z]{2}/.test(text);
const decode = (text: string) => nodeText(parseHtml(text).nodes);
const escape = (text: string) => text.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

const amountFormat = new Intl.NumberFormat("zh-CN", { useGrouping: false, maximumFractionDigits: 4 });
const rateFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const smallFormat = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 3 });
function chineseAmount(value: number) {
  if (!Number.isFinite(value)) throw new Error("Non-finite amount in report translation");
  const abs = Math.abs(value);
  const [scale, suffix] = abs >= 1e12 ? [1e12, "万亿"] : abs >= 1e8 ? [1e8, "亿"] : abs >= 1e4 ? [1e4, "万"] : [1, ""];
  return (value < 0 ? "−" : "") + (abs < 0.01 ? smallFormat : amountFormat).format(abs / scale) + suffix;
}

/** The bound value is expressed in its declared unit, e.g. 1200 USDm or 25 percent. */
export function localizeBoundFigure(raw: string, unit: string, shown: string): string {
  let kind: ReturnType<typeof arithmeticUnit>;
  try { kind = arithmeticUnit(unit); }
  catch { return shown; } // An older producer may have emitted a proprietary unit.
  const value = Number(raw);
  if (!raw.trim() || !Number.isFinite(value)) throw new Error("Missing or non-finite figure in report translation");
  const signed = (value < 0 ? "−" : shown.trimStart().startsWith("+") ? "+" : "");
  const abs = Math.abs(value);
  const display = signed + (abs < 0.01 ? smallFormat : rateFormat).format(abs);
  const name = unit.toLowerCase().replace(/[\s_()]/g, "");
  if (kind.baseUnit === "ratio") {
    if (name === "percentagepoints") return display + "个百分点";
    if (kind.scale === 0.01) return display + "%";
    if (kind.scale === 0.0001) return display + "个基点";
    if (/^(?:ratio|multiple|multiples|turn|turns|x)$/.test(name)) return display + "倍";
    return signed + chineseAmount(abs);
  }
  if (kind.baseUnit === "GW") return display + "吉瓦";
  if (kind.baseUnit === "entity") return display + "家";
  if (kind.baseUnit === "segment") return display + "个分部";
  if (kind.baseUnit === "weeks") return display + "周";
  if (kind.baseUnit === "days") return display + "天";
  if (kind.baseUnit === "years") return display + "年";
  const amount = signed + chineseAmount(abs * kind.scale);
  if (kind.baseUnit === "shares") return amount + "股";
  const currency = kind.baseUnit.split("/")[0]!;
  return amount + currencyName(currency, "zh-CN") + (kind.baseUnit.endsWith("/shares") ? "/股" : "");
}

/** Numeric labels in older SVGs have no frozen chart object. Only unambiguous display forms are reformatted. */
export function localizeFinancialLabel(source: string): string | null {
  const text = source.trim().replace(/^(HK\$|NT\$|[$€£])([+−-])/, "$2$1");
  // Filing periods are durations, never monetary M (million) suffixes.
  const period = /^(3|6|9|12)M\s+(20\d{2})$/.exec(text);
  if (period) return `${period[2]}年前${period[1]}个月`;
  const accounting = /^(HK\$|NT\$|[$€£])\(([\d,.]+)\)(\s*(?:trillion|billion|million|thousand|bn|mn|[KMBT]))?$/i.exec(text)
    ?? /^\((HK\$|NT\$|[$€£])([\d,.]+)(\s*(?:trillion|billion|million|thousand|bn|mn|[KMBT]))?\)$/i.exec(text);
  if (accounting) return localizeFinancialLabel(`-${accounting[1]}${accounting[2]}${accounting[3] ?? ""}`);
  const symbols: Record<string, string> = { "$": "USD", "€": "EUR", "£": "GBP", "HK$": "HKD", "NT$": "TWD" };
  const scale: Record<string, number> = { K: 1e3, M: 1e6, B: 1e9, T: 1e12, THOUSAND: 1e3, MILLION: 1e6, BILLION: 1e9, TRILLION: 1e12, BN: 1e9, MN: 1e6 };
  const money = /^([+−-]?)(HK\$|NT\$|[$€£])([\d,]+(?:\.\d+)?)\s*(trillion|billion|million|thousand|bn|mn|[KMBT])?$/i.exec(text);
  if (money) {
    const value = Number(money[3]!.replace(/,/g, "")) * (scale[money[4]?.toUpperCase() ?? ""] ?? 1) * (money[1] === "−" || money[1] === "-" ? -1 : 1);
    const currency = symbols[money[2]!.toUpperCase()]!;
    if (!money[4]) {
      const decimals = Math.min(20, money[3]!.split(".")[1]?.length ?? 0);
      return (money[1] === "+" ? "+" : value < 0 ? "−" : "") + Math.abs(value).toLocaleString("zh-CN", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + currencyName(currency, "zh-CN");
    }
    return (money[1] === "+" ? "+" : "") + chineseAmount(value) + currencyName(currency, "zh-CN");
  }
  const code = /^([+−-]?)([\d,]+(?:\.\d+)?)([KMBT])? ([A-Z]{3})$/.exec(text);
  if (code && currencyName(code[4]!, "zh-CN") !== code[4]) {
    const value = Number(code[2]!.replace(/,/g, "")) * (scale[code[3] ?? ""] ?? 1) * (code[1] === "−" || code[1] === "-" ? -1 : 1);
    return (code[1] === "+" ? "+" : "") + chineseAmount(value) + currencyName(code[4]!, "zh-CN");
  }
  const quantity = /^([+−-]?)([\d,]+(?:\.\d+)?)\s*(trillion|billion|million|thousand|bn|mn|[KMBT])$/i.exec(text);
  if (quantity) return (quantity[1] === "-" ? "−" : quantity[1]) + chineseAmount(Number(quantity[2]!.replace(/,/g, "")) * scale[quantity[3]!.toUpperCase()]!);
  if (/^[+−-]?[\d,.]+\s+(?:pp|pts?|percentage points?)$/i.test(text)) return text.replace(/\s+(?:pp|pts?|percentage points?)$/i, "个百分点");
  if (/^[+−-]?[\d,.]+\s+bps$/i.test(text)) return text.replace(/\s+bps$/i, "个基点");
  if (/^[+−-]?[\d,.]+[×x]$/.test(text)) return text.replace(/[×x]$/, "倍");
  if (/^FY to \d{4}\.\d{2}$/.test(text)) return `截至 ${text.slice(6)} 财年`;
  return null;
}

/** Ranges point only into SVG text and accessibility labels; tags, CSS and geometry are never rewritten. */
function svgTexts(svg: string): SvgText[] {
  const out: SvgText[] = [], stack: string[] = [];
  let index = 0;
  for (const match of svg.matchAll(/<[^>]*>|[^<]+/g)) {
    const token = match[0], from = match.index;
    if (token.startsWith("<")) {
      const close = /^<\/([\w:-]+)/.exec(token);
      if (close) { stack.pop(); continue; }
      const tag = /^<([\w:-]+)/.exec(token)?.[1]?.toLowerCase();
      if (!tag) continue;
      for (const attr of token.matchAll(/\baria-label=("([^"]*)"|'([^']*)')/g)) {
        const value = attr[2] ?? attr[3] ?? "", offset = attr.index + attr[0].indexOf("=") + 2;
        out.push({ id: `svg:${index++}`, from: from + offset, to: from + offset + value.length, text: decode(value) });
      }
      if (!/\/>$/.test(token)) stack.push(tag);
    } else if (stack.some(tag => tag === "text" || tag === "tspan" || tag === "title" || tag === "desc") && token.trim()) {
      out.push({ id: `svg:${index++}`, from, to: from + token.length, text: decode(token) });
    }
  }
  return out;
}

export function chartTranslationUnits(chart: ArtifactChart): ChartTranslationUnit[] {
  const out: ChartTranslationUnit[] = [];
  const add = (field: string, text: string | null) => { if (text && english(text) && localizeFinancialLabel(text) === null) out.push({ id: key(chart, field), text }); };
  add("title", chart.title);
  chart.points.forEach((point, i) => { add(`point:${i}:period`, point.period); add(`point:${i}:text`, point.text); });
  if (chart.compiled) {
    const compiled = chart.compiled;
    add("compiled:title", compiled.title); add("compiled:subtitle", compiled.subtitle);
    compiled.series.forEach(series => add(`series:${series.id}:label`, series.label));
    compiled.periods.forEach((period, i) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(period.end)) add(`compiled:period:${i}`, period.label); });
    compiled.annotations.forEach((annotation, i) => add(`annotation:${i}`, annotation.text));
    compiled.bands.forEach((band, i) => add(`band:${i}`, band.label));
  } else for (const part of svgTexts(chart.svg)) add(part.id, part.text);
  return out;
}

/** The source chart's numeric values, periods, scales, marks and references remain the frozen source's. */
export function localizeArtifactChart(chart: ArtifactChart, translations: ReadonlyMap<string, string>): ArtifactChart {
  const text = (field: string, source: string) => {
    const numeric = localizeFinancialLabel(source);
    if (numeric !== null) return numeric;
    if (!english(source)) return source;
    const translated = translations.get(key(chart, field));
    if (translated === undefined) throw new Error(`Missing chart translation: ${key(chart, field)}`);
    return translated;
  };
  const title = text("title", chart.title);
  const points = chart.points.map((point, i) => ({ ...point, period: text(`point:${i}:period`, point.period), text: text(`point:${i}:text`, point.text) }));
  if (!chart.compiled) {
    const parts = svgTexts(chart.svg).sort((a, b) => b.from - a.from);
    let svg = chart.svg;
    for (const part of parts) {
      const localized = text(part.id, part.text);
      if (localized !== part.text) svg = svg.slice(0, part.from) + escape(localized) + svg.slice(part.to);
    }
    return { ...chart, title, points, svg };
  }
  const source = chart.compiled;
  const numeric = (value: number, unit: CompiledSeries["unit"], currency: string | null, original: string | null) => {
    if (original?.endsWith("%")) return original;
    return formatFigure(value, unit, currency, undefined, "zh-CN");
  };
  const axis = (sourceAxis: CompiledAxis | null): CompiledAxis | null => sourceAxis && ({
    ...sourceAxis, ticks: sourceAxis.ticks.map(tick => ({ ...tick, label: tick.label.endsWith("%") ? tick.label : tickLabel(tick.value, sourceAxis.unit, sourceAxis.currency, undefined, "zh-CN") })),
  });
  const series = source.series.map(s => ({ ...s, label: text(`series:${s.id}:label`, s.label), text: s.values.map((v, i) => v === null ? null : numeric(v, s.unit, s.currency, s.text[i] ?? null)) }));
  const categorical = source.periods.some(period => !/^\d{4}-\d{2}-\d{2}$/.test(period.end));
  const periods = source.periods.map((period, i) => ({
    ...period,
    label: /^\d{4}-\d{2}-\d{2}$/.test(period.end) ? periodLabel(period.end, source.span, "zh-CN") : text(`compiled:period:${i}`, period.label),
  }));
  const latest = source.periods.length - 1;
  const compiled: CompiledChart = {
    ...source,
    title: source.title === null ? null : text("compiled:title", source.title),
    subtitle: source.subtitle === null ? null : text("compiled:subtitle", source.subtitle),
    periods,
    series,
    axes: { left: axis(source.axes.left), right: axis(source.axes.right) },
    annotations: source.annotations.map((annotation, i) => ({ ...annotation, text: text(`annotation:${i}`, annotation.text) })),
    bands: source.bands.map((band, i) => ({ ...band, label: band.label === null ? null : text(`band:${i}`, band.label) })),
    summary: categorical
      ? `${title}：${periods.map((p, i) => `${p.label} ${series.map(s => s.text[i] ?? "未披露").join("/")}`).join("；")}。`
      : `${title}，截至 ${periods[latest]?.label ?? ""} 的 ${periods.length} 个${source.span === "quarter" ? "季度" : "财年"}：${series.map(s => `${s.label} ${s.text[latest] ?? "未披露"}`).join("；")}。`,
  };
  const width = 720;
  return { ...chart, title, points, compiled, svg: renderChartSvg(compiled, { width, height: chartHeight(width, compiled.aspect) }, { still: true, locale: "zh-CN" }) };
}

const diagramKey = (diagram: ArtifactDiagram, field: string) => `diagram:${diagram.id}:${field}`;

export function diagramTranslationUnits(diagram: ArtifactDiagram): ChartTranslationUnit[] {
  const out: ChartTranslationUnit[] = [];
  const add = (field: string, value: string | undefined) => {
    if (value && english(value) && localizeFinancialLabel(value) === null) out.push({ id: diagramKey(diagram, field), text: value });
  };
  add("title", diagram.title);
  add("caption", diagram.caption);
  for (const part of svgTexts(diagram.svg)) add(part.id, part.text);
  return out;
}

export function localizeArtifactDiagram(diagram: ArtifactDiagram, translations: ReadonlyMap<string, string>): ArtifactDiagram {
  const text = (field: string, source: string) => {
    const numeric = localizeFinancialLabel(source);
    if (numeric !== null) return numeric;
    if (!english(source)) return source;
    const translated = translations.get(diagramKey(diagram, field));
    if (translated === undefined) throw new Error(`Missing diagram translation: ${diagramKey(diagram, field)}`);
    return translated;
  };
  const title = text("title", diagram.title);
  const caption = diagram.caption === undefined ? undefined : text("caption", diagram.caption);
  const parts = svgTexts(diagram.svg).sort((a, b) => b.from - a.from);
  let svg = diagram.svg;
  for (const part of parts) {
    const localized = text(part.id, part.text);
    if (localized !== part.text) svg = svg.slice(0, part.from) + escape(localized) + svg.slice(part.to);
  }
  return { ...diagram, title, ...(caption !== undefined ? { caption } : {}), svg };
}
