import { numericClaimIssues } from "./numeric-claims.ts";
import { z } from "zod";
import { arithmeticUnit, arithmeticValueInUnit } from "../../../lib/computed-units.ts";
import { parseHtml, serializeHtml, type HtmlNode } from "../../../foundation/publishing/artifact-runtime/html.ts";
import type { DataProvenanceSourceEntry } from "../../../foundation/publishing/artifact-contract.ts";
import type { WorkspaceComputationRecord } from "../../../ai/computer/contract.ts";
import type { MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";

type Sources = Record<string, DataProvenanceSourceEntry & { concept?: string | null; dimensions?: string }>;
type Computations = Record<string, WorkspaceComputationRecord>;

// The prose index only admits explicit magnitudes. Under-specified amounts in a
// table must go through the table parser, which has the row and header context.
const AMOUNT =
  /(?<![\w.,$€£+-])(?:([-−])\s*)?(?:(US\$|\$|€|£)\s*(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(trillion|billion|million|thousand|bn|mn|[tbmk])\b|(\d+(?:\.\d+)?)\s*(%|percent\b|bps\b|basis points\b|[- ]?weeks?\b|days?\b|GW\b))/gi;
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

function scaledAmount(digits: string, scale: string, legacy = false) {
  const raw = digits.replaceAll(",", "");
  const multiplier = scales[scale.toLowerCase()]!;
  // Parse the decimal and magnitude together to avoid rounding a scaled
  // dollar amount twice. Historical formula receipts retain the old operation.
  return legacy ? Number(raw) * multiplier : Number(raw + "e" + Math.log10(multiplier));
}

export function indexProseAmounts(
  sources: Sources,
  passages: Iterable<[string, string]>,
  options?: { replayLegacyMagnitudes?: boolean },
) {
  const lines: string[] = [];
  for (const [id, text] of passages) {
    const owner = sources[id];
    if (!owner || !Object.hasOwn(sources, id)) continue;
    for (const m of text.matchAll(AMOUNT)) {
      const start = m.index! + m[0].length - m[0].trimStart().length;
      const label = text
        .slice(Math.max(0, start - 82), start + m[0].length + 78)
        .replace(/\s+/g, " ")
        .trim();
      const unit = m[2]
        ? m[2] === "€"
          ? "EUR"
          : m[2] === "£"
            ? "GBP"
            : "USD"
        : /^b/i.test(m[7]!)
          ? "bps"
          : /week/i.test(m[7]!)
            ? "weeks"
            : /^day/i.test(m[7]!)
              ? "days"
              : /^GW$/i.test(m[7]!)
                ? "GW"
                : "percent";
      const value = m[2] ? scaledAmount(m[3]! + (m[4] ?? ""), m[5]!, options?.replayLegacyMagnitudes) : Number(m[6]);
      if (!Number.isFinite(value)) continue;
      const before = text.slice(Math.max(0, start - 45), start);
      const after = text.slice(start + m[0].length);
      // Parenthesized amounts in prose may be either accounting negatives or
      // explanatory restatements. Never guess their sign.
      if (/\(\s*$/.test(before) && /^\s*\)/.test(after)) continue;
      const range = m[1] && /(?:%|\b(?:million|billion|percent|bps)|\d[BMT])\s*$/i.test(before);
      const add = (offset: number, shown: string, valueBase: number, replayOnly = false) => {
        const ref = "n_" + id + "_" + offset;
        if (!Number.isFinite(valueBase) || Object.hasOwn(sources, ref)) return;
        sources[ref] = { ...owner, ref, label, shown, unit, valueBase, period: "period not stated", locator: id + " @" + offset };
        if (!replayOnly) lines.push(JSON.stringify({ ref, source: id, shown, label, unit, valueBase }));
      };
      // In "$90 to $95 billion" the unit printed at the right applies to both
      // endpoints. Require two matching currency symbols and a range delimiter.
      if (m[2] && !m[1]) {
        const left = /(?<![\w.,$€£+−-])((US\$|\$|€|£)\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(?:to|through|[–—])\s*$/i.exec(before);
        if (left && left[2]!.toUpperCase() === m[2].toUpperCase() && !/\bnegative\s*$/i.test(before.slice(0,left.index))) {
          const low = scaledAmount(left[1]!.replace(/^(?:US)?[$€£]\s*/i, ""), m[5]!);
          add(start - left[0].length, left[1]!, low * arithmeticUnit(unit).scale);
        }
      }
      const shown = range ? m[0].slice(1).trim() : m[0].trim();
      const valueBase = (m[1] && !range ? -1 : 1) * value * arithmeticUnit(unit).scale;
      const negative = !m[1] && /\bnegative\s+$/i.exec(before);
      if (negative) {
        // New references start at the explicit sign. Only a historical replay
        // may resolve the older unsigned operand at the currency symbol.
        add(start - negative[0].length, negative[0] + shown, -valueBase);
        if (options?.replayLegacyMagnitudes) add(start, shown, valueBase, true);
      } else {
        add(start, shown, valueBase);
      }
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
        display: formatAmount(src.valueBase! / arithmeticUnit(displayUnit(src)).scale, displayUnit(src)),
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

export function displayUnit(source: Sources[string]) {
  // Inline XBRL often encodes a printed tax rate as a pure decimal fraction.
  // Require agreement with the printed scale before changing its presentation.
  if (source.unit === "ratio" && typeof source.valueBase === "number" && source.shown) {
    const printed = source.shown.trim().replace(/%$/, "").trim();
    if (
      /^-?\d+(?:\.\d+)?$/.test(printed) &&
      Math.abs(Number(printed) - source.valueBase * 100) < 1e-7 &&
      (source.shown.includes("%") || /rate|margin|percentage|percent/i.test(source.label))
    )
      return "percent";
  }
  return source.unit!;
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
  const unit = displayUnit(src);
  return { value: src.valueBase / arithmeticUnit(unit).scale, unit, origin: "source", period: src.period };
}

const token = /\{\{([a-zA-Z0-9_.:-]+)\}\}/g;
function rejectReformatting(text: string, field: string) {
  const masked = text.normalize("NFKC").replace(token, "@");
  if (
    /(?:^|[\s(])[-−+]\s*@|@\s*(?:x\b|×|bps\b|basis points?\b|per ?cent\b|million\b|billion\b|trillion\b|thousand\b|[KMBT]\b|dollars?\b|USD\b)|\d@|@\d/i.test(
      masked,
    )
  ) {
    throw Error(
      field +
        ": the host supplies each signed value with its own scale and unit. Remove manual signs, multipliers or units.",
    );
  }
}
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
  if (
    /\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty|thirty|forty|fifty|hundred)\s+(?:per ?cent|bps|basis points|million|billion|trillion|dollars|weeks?)\b/i.test(
      rest,
    ) ||
    /[\p{N}$€£%]|\{\{|\}\}/u.test(rest)
  )
    throw Error(field + ": replace literal figures with {{ref}} or omit unsupported precision: " + text.slice(0, 175));
}

function normalizeDurations(text: string, sources: Sources, computed: Computations) {
  return text.replace(/(\{\{([a-zA-Z0-9_.:-]+)\}\})[ \t]+(weeks?|days?|years?)\b/gi, (full, token, ref, word) => {
    const unit = figure(ref, sources, computed).unit;
    return arithmeticUnit(unit).baseUnit === word.toLowerCase().replace(/s$/, "")+"s" ? token : full;
  });
}

export function bindText(text: string, sources: Sources, computed: Computations, field: string) {
  const issues = numericClaimIssues(text, sources, computed);
  if (issues.length) throw Error(field + ": " + issues.join(" "));
  rejectReformatting(text, field);
  checkProse(text, field);
  return normalizeDurations(text,sources,computed).replace(token, (_, ref: string) => {
    const f = figure(ref, sources, computed);
    return formatAmount(f.value, f.unit);
  });
}

export function bindBlock(html: string, sources: Sources, computed: Computations, field: string) {
  const parsed = parseHtml(html);
  if (parsed.errors.length) throw Error(field + ": " + parsed.errors.join(", "));
  const reading = (nodes: HtmlNode[]): string =>
    nodes
      .map((n) =>
        n.type === "text"
          ? n.text
          : reading(n.children) + (/^(?:p|h[234]|table|th|td|li|div|dd|dt|br)$/.test(n.tag) ? "\n" : ""),
      )
      .join("");
  const plain = reading(parsed.nodes);
  const issues = numericClaimIssues(plain, sources, computed);
  if (issues.length) throw Error(field + ": " + issues.join(" "));
  rejectReformatting(plain, field);
  const walk = (nodes: HtmlNode[]): HtmlNode[] =>
    nodes.flatMap((node): HtmlNode[] => {
      if (node.type === "element") {
        if (
          node.tag === "a" &&
          node.children.length === 1 &&
          node.children[0]?.type === "text" &&
          /^(?:source|filing|link|here|source filing|ref|evidence)$/i.test(node.children[0].text.trim())
        )
          throw Error(field + ": link meaningful words already in the sentence instead of generic source or filing anchors");
        if (node.tag === "data") throw Error(field + ": use {{ref}} instead of authoring <data>.");
        for (const [key, s] of node.attrs) {
          if (key === "title" || key === "data-content") checkProse(s, field);
          if (s.includes("{{") || key === "data-sort-value")
            throw Error(field + ": numbers cannot be authored in attributes");
        }
        return [{ ...node, children: walk(node.children) }];
      }
      node.text = normalizeDurations(node.text,sources,computed);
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
  if (raw && typeof raw === "object" && "span" in raw && raw.span !== "quarter" && raw.span !== "fiscal_year") {
    throw Error("Charts support only quarter (3M) or fiscal_year (12M). Show other intervals in a table and remove the unsupported chart file and figure.");
  }
  const chart = chartInput.parse(raw);
  const sourceIds = new Set<string>();
  const ids = new Set<string>();
  const series = chart.series.map((s) => {
    if (ids.has(s.id)) throw Error("Duplicate chart series " + s.id);
    ids.add(s.id);
    if (s.unit === "points")
      throw Error("Use percent for chart rates. Percentage-point changes require a separate definition.");
    let seriesKey: string | undefined;
    const unit = s.unit === "per_share" ? (s.currency ?? "USD") + "/shares" : s.unit;
    const dates = new Set<string>();
    const points = s.points.map(({ ref }) => {
      const f = figure(ref, sources, computed);
      const end = f.period?.match(/\d{4}-\d{2}-\d{2}$/)?.[0];
      if (!end || dates.has(end)) throw Error("Chart " + s.id + " needs distinct dates. Check " + ref);
      const months = /^(\d+) months/.exec(f.period!)?.[1];
      if (!months && !f.period!.startsWith("at ")) throw Error("Chart requires known duration for " + ref);
      const item = sources[ref];
      const key = JSON.stringify([months ?? "at", item ? item.concept || item.label : "computed", item?.dimensions ?? ""]);
      if (seriesKey !== undefined && key !== seriesKey)
        throw Error("Chart " + s.id + " must use one consistent concept, scope and duration");
      seriesKey = key;
      if (f.unit === "number" && (s.unit === "ratio" || s.unit === "percent"))
        throw Error("Chart cannot convert an untyped count into a rate");
      if (months && Number(months) !== (chart.span === "quarter" ? 3 : 12))
        throw Error("Chart duration mismatch for " + ref + ". Show 6M/9M figures in a table and delete the unsupported chart and figure.");
      if (s.unit === "USD" && s.currency && s.currency !== "USD") throw Error("Inconsistent chart currency");
      dates.add(end);
      sourceIds.add(ref);
      return { ref, end, value: arithmeticValueInUnit(f, unit) };
    });
    return { ...s, label: bindText(s.label, sources, computed, "Chart series"), points };
  });
  return { ...chart, title: bindText(chart.title, sources, computed, "Chart title"), series, sourceIds: [...sourceIds] };
}
