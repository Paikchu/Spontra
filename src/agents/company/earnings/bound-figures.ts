import { z } from "zod";
import { arithmeticUnit, arithmeticValueInUnit } from "../../../lib/computed-units.ts";
import { parseHtml, serializeHtml, type HtmlNode } from "../../../foundation/publishing/artifact-runtime/html.ts";
import type { DataProvenanceSourceEntry } from "../../../foundation/publishing/artifact-contract.ts";
import type { WorkspaceComputationRecord } from "../../../ai/computer/contract.ts";
import type { MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import type { FilingSpec } from "./filing-spec.ts";

type Sources = Record<string, DataProvenanceSourceEntry>;
type Computations = Record<string, WorkspaceComputationRecord>;

// Selected by the session, never by the agent's workspace. A missing plan must not
// downgrade a session to authored JavaScript.
export function usesBoundFigures(spec: FilingSpec): boolean {
  return spec.shadow === true && spec.isolatedEvaluation === true;
}

// The prose index only admits explicit magnitudes. Under-specified amounts in a
// table must go through the table parser, which has the row and header context.
const AMOUNT =
  /(?<![\w.,$€£(+-])([-−]?)\s*(?:(US\$|\$|€|£)\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(trillion|billion|million|thousand|bn|mn|[tbmk])\b|(\d+(?:\.\d+)?)\s*(%|percent\b|bps\b|basis points\b))/gi;
const scales: Record<string, number> = {
  t: 1e12,
  trillion: 1e12,
  b: 1e9,
  bn: 1e9,
  billion: 1e9,
  m: 1e6,
  mn: 1e6,
  million: 1e6,
  k: 1e3,
  thousand: 1e3,
};

export function indexProseAmounts(sources: Sources, passages: Iterable<[string, string]>) {
  const lines: string[] = [];
  for (const [id, text] of passages) {
    const owner = sources[id];
    if (!owner || !Object.hasOwn(sources, id)) continue;
    for (const m of text.matchAll(AMOUNT)) {
      const start = m.index! + m[0].length - m[0].trimStart().length;
      const ref = "n_" + id + "_" + start;
      if (Object.hasOwn(sources, ref)) continue;
      const label = text
        .slice(Math.max(0, start - 82), start + m[0].length + 78)
        .replace(/\s+/g, " ")
        .trim();
      const unit = m[2] ? (m[2] === "€" ? "EUR" : m[2] === "£" ? "GBP" : "USD") : /^b/i.test(m[7]!) ? "bps" : "percent";
      const value = m[2] ? Number(m[3]!.replaceAll(",", "") + (m[4] ?? "")) * scales[m[5]!.toLowerCase()]! : Number(m[6]);
      if (!Number.isFinite(value)) continue;
      const shown = m[0].trim();
      const valueBase = (m[1] ? -1 : 1) * value * arithmeticUnit(unit).scale;
      sources[ref] = {
        ...owner,
        ref,
        label,
        shown,
        unit,
        valueBase,
        period: "period not stated",
        locator: id + " @" + start,
      };
      lines.push(JSON.stringify({ ref, source: id, shown, label, unit, valueBase }));
    }
  }
  return lines;
}

/** Candidate changes, never a prescribed ranking of investment importance.
 * Only match the same tagged concept, dimensions, unit and fiscal duration. */
export function changeOverview(snapshots: MaterialSnapshot[], sources: Sources): string {
  const end = snapshots[0]?.filing.reportDate;
  if (!end) return "";
  const byKey = new Map<string, Map<string, Set<string>>>();
  for (const snapshot of snapshots) {
    for (const f of snapshot.facts) {
      if (
        !f.tagged ||
        !f.concept ||
        !f.periodEnd ||
        f.periodMonths === null ||
        !Number.isFinite(sources[f.factId]?.valueBase)
      )
        continue;
      const key = JSON.stringify([f.concept, f.dimensions, f.unit, f.periodMonths]);
      const periods = byKey.get(key) ?? new Map<string, Set<string>>();
      const refs = periods.get(f.periodEnd) ?? new Set<string>();
      refs.add(f.factId);
      periods.set(f.periodEnd, refs);
      byKey.set(key, periods);
    }
  }
  const lines: string[] = [];
  for (const [key, periods] of byKey) {
    const [concept, dimensions, unit, months] = JSON.parse(key);
    const single = (at: string) => {
      const refs = [...(periods.get(at) ?? [])];
      if (!refs.length || new Set(refs.map((ref) => sources[ref]!.valueBase)).size !== 1) return;
      const src = sources[refs[0]!]!;
      return {
        ref: src.ref,
        end: at,
        display: formatAmount(src.valueBase! / arithmeticUnit(unit).scale, unit),
        valueBase: src.valueBase!,
      };
    };
    const now = single(end);
    if (!now) continue;
    const changes = [];
    for (const at of periods.keys()) {
      const days = (Date.parse(end) - Date.parse(at)) / 86400000;
      const basis =
        Math.abs(days - 365) <= 14 ? "YoY" : Math.abs(days - 91) <= 10 && (months === 3 || months === 0) ? "QoQ" : null;
      if (!basis) continue;
      const prior = single(at);
      if (prior)
        changes.push({
          basis,
          prior,
          growthPct: prior.valueBase > 0 ? Number(((now.valueBase / prior.valueBase - 1) * 100).toFixed(3)) : null,
        });
    }
    if (changes.length) lines.push(JSON.stringify({ concept, dimensions, unit, months, now, changes }));
  }
  return lines.join("\n");
}

const decimal = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
export function formatAmount(value: number, unit: string) {
  const u = arithmeticUnit(unit);
  const v = value * u.scale;
  if (!Number.isFinite(v)) throw Error("Invalid figure");
  const magnitude = Math.abs(v);
  const sign = v < 0 ? "-" : "";
  const fmt = (x: number) => (x !== 0 && x < 0.01 ? String(Number(x.toPrecision(3))) : decimal.format(x));
  if (/^(percent|%|percentagepoints)$/i.test(unit)) return sign + fmt(magnitude * 100) + "%";
  if (/^(bps?|basispoints?)$/i.test(unit)) return sign + fmt(magnitude * 10000) + " bps";
  if (u.baseUnit === "ratio") return sign + fmt(magnitude) + (unit === "ratio" ? "×" : "");
  const currency = /^[A-Z]{3}(?=\/|$)/.exec(u.baseUnit)?.[0];
  const prefix = currency === "USD" ? "$" : currency ? currency + " " : "";
  const [factor, suffix] =
    magnitude >= 1e9 ? ([1e9, "B"] as const) : magnitude >= 1e6 ? ([1e6, "M"] as const) : ([1, ""] as const);
  const tail =
    u.baseUnit === "shares" ? " shares" : u.baseUnit.endsWith("/shares") ? "/share" : currency ? "" : " " + u.baseUnit;
  return sign + prefix + fmt(magnitude / factor) + suffix + tail;
}

function figure(ref: string, sources: Sources, computed: Computations) {
  const c = Object.hasOwn(computed, ref) ? computed[ref] : undefined;
  if (c)
    return {
      value: c.value,
      unit: c.unit,
      origin: "computed",
      period: "period" in c && typeof c.period === "string" ? c.period : c.inputs[0]?.period,
    };
  const src = Object.hasOwn(sources, ref) ? sources[ref] : undefined;
  if (!src?.unit || typeof src.valueBase !== "number" || !Number.isFinite(src.valueBase)) {
    throw Error("No numeric fact for " + ref + ". Use a facts.jsonl ref or amounts.jsonl ref, never a whole passage.");
  }
  return { value: src.valueBase / arithmeticUnit(src.unit).scale, unit: src.unit, origin: "source", period: src.period };
}

const token = /\{\{([a-zA-Z0-9_.:-]+)\}\}/g;
function checkProse(text: string, field: string) {
  // Keep only calendar and document identifiers literal. Decode entities and
  // normalize Unicode before validation. Dollar-prefixed years are still amounts.
  const rest = text
    .normalize("NFKC")
    .replace(token, " ")
    .replace(
      /\b(?:Q[1-4]|H[12]|FY(?:20)?\d\d|[1-4]Q(?:20)?\d\d|10-[KQ]|8-K|6-K|20-F|40-F|(?:Note|Item|Part|Section)\s+\d+(?:\.\d+)?)\b/gi,
      " ",
    )
    .replace(/(?<![\w$£€.,])(?:19|20)\d\d(?:-\d\d-\d\d)?\b(?!\s*(?:%|bps|million|billion|shares|dollars))/gi, " ");
  if (/[\p{N}$€£%]|\{\{|\}\}/u.test(rest))
    throw Error(field + ": replace literal figures with {{ref}} or omit unsupported precision: " + text.slice(0, 175));
}

export function bindText(text: string, sources: Sources, computed: Computations, field: string) {
  checkProse(text, field);
  return text.replace(token, (_, ref: string) => {
    const f = figure(ref, sources, computed);
    return formatAmount(f.value, f.unit);
  });
}

export function bindBlock(html: string, sources: Sources, computed: Computations, field: string) {
  const parsed = parseHtml(html);
  if (parsed.errors.length) throw Error(field + ": " + parsed.errors.join(", "));
  const walk = (nodes: HtmlNode[]): HtmlNode[] =>
    nodes.flatMap((node): HtmlNode[] => {
      if (node.type === "element") {
        if (node.tag === "data") throw Error(field + ": use {{ref}} instead of authoring <data>.");
        for (const [key, s] of node.attrs) {
          if (key === "title" || key === "data-content") checkProse(s, field);
          if (s.includes("{{") || key === "data-sort-value")
            throw Error(field + ": numbers cannot be authored in attributes");
        }
        return [{ ...node, children: walk(node.children) }];
      }
      checkProse(node.text, field);
      const out: HtmlNode[] = [];
      let start = 0;
      for (const m of node.text.matchAll(token)) {
        const ref = m[1]!;
        const f = figure(ref, sources, computed);
        if (m.index! > start) out.push({ type: "text", text: node.text.slice(start, m.index) });
        out.push({
          type: "element",
          tag: "data",
          attrs: [
            ["value", String(f.value)],
            ["data-ref", ref],
            ["data-origin", f.origin],
            ["data-unit", f.unit],
          ],
          children: [{ type: "text", text: formatAmount(f.value, f.unit) }],
        });
        start = m.index! + m[0].length;
      }
      if (start < node.text.length) out.push({ type: "text", text: node.text.slice(start) });
      return out;
    });
  return serializeHtml(walk(parsed.nodes));
}

const chartInput = z
  .object({
    id: z.string(),
    title: z.string(),
    aspect: z.string().optional(),
    span: z.enum(["quarter", "fiscal_year"]),
    mark: z.string(),
    series: z
      .array(
        z
          .object({
            id: z.string(),
            label: z.string(),
            unit: z.string(),
            currency: z.string().nullable().optional(),
            points: z.array(z.object({ ref: z.string().min(1) }).strict()).min(1),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

export function bindChart(raw: unknown, sources: Sources, computed: Computations) {
  const chart = chartInput.parse(raw);
  const sourceIds = new Set<string>();
  const series = chart.series.map((s) => {
    const unit = s.unit === "per_share" ? (s.currency ?? "USD") + "/shares" : s.unit === "points" ? "number" : s.unit;
    const dates = new Set<string>();
    const points = s.points.map(({ ref }) => {
      const f = figure(ref, sources, computed);
      const end = f.period?.match(/\d{4}-\d{2}-\d{2}$/)?.[0];
      if (!end || dates.has(end)) throw Error("Chart " + s.id + " needs distinct dates. Check " + ref);
      const months = /^(\d+) months/.exec(f.period!)?.[1];
      if (months && Number(months) !== (chart.span === "quarter" ? 3 : 12))
        throw Error("Chart duration mismatch for " + ref);
      if (s.unit === "USD" && s.currency && s.currency !== "USD") throw Error("Inconsistent chart currency");
      dates.add(end);
      sourceIds.add(ref);
      return { end, value: arithmeticValueInUnit(f, unit) };
    });
    return { ...s, label: bindText(s.label, sources, computed, "Chart series"), points };
  });
  return { ...chart, title: bindText(chart.title, sources, computed, "Chart title"), series, sourceIds: [...sourceIds] };
}
