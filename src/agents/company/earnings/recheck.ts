import { checkBlock, figureInText, quoteInText } from "../../../foundation/publishing/artifact-runtime/html.ts";
import { readPublishedDocument, readWorkState, recordCheck } from "../../../foundation/publishing/artifact/store.ts";
import { listFilingMaterials, readMaterialSnapshot } from "../../../foundation/filing-material/index.ts";
import { sourceText } from "../../../foundation/filing-material/read.ts";
import { buildSourceProvenance } from "../../../foundation/filing-material/export.ts";
import { withSourceReadings } from "../../../foundation/filing-material/original.ts";
import type { MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import type { ArtifactChart, DataProvenanceSourceEntry } from "../../../foundation/publishing/artifact-contract.ts";
import { formatFigure } from "../../../foundation/publishing/lens/format.ts";
import { arithmeticUnit, arithmeticValueInUnit } from "../../../lib/computed-units.ts";
import type { AnalysisEnv } from "../../../operations.ts";
import { evaluate, namesIn, replayComputed } from "./facts.ts";
import type { FilingWork, PeriodicState } from "./filing-spec.ts";
import { displayUnit, formatAmount, indexProseAmounts } from "./bound-figures.ts";
import { indexReconciliationRows } from "./reconciliation-rows.ts";
import { replayStoredMetric } from "./numeric-engine.ts";

export type RecheckItem = { block: string; kind: "figure" | "quote"; ref: string; shown: string; status: "holds" | "differs" | "unreadable"; reason?: string };
export type RecheckResult = { version: number; checked: number; holds: number; differs: number; unreadable: number; items: RecheckItem[] };

// Rebuild exactly the pinned numeric evidence. Never substitute an amount
// copied from a report, or a newer filing, when its original text is missing.
function replayNumbers(snapshots: MaterialSnapshot[], periodic: PeriodicState) {
  const sources: Record<string, DataProvenanceSourceEntry> = Object.create(null);
  const passages: [string, string][] = [];
  for (const snapshot of snapshots) {
    for (const [ref, source] of Object.entries(buildSourceProvenance(snapshot))) sources[ref] ??= source;
    for (const fact of snapshot.facts) {
      const source = sources[fact.factId];
      if (source && fact.tagged && fact.concept) Object.assign(source, { concept: fact.concept, dimensions: fact.dimensions });
    }
    for (const b of snapshot.blocks) {
      if (b.kind === "paragraph") passages.push([b.id, b.readingText ?? b.text ?? ""]);
    }
  }
  for (const [ref, text] of Object.entries(periodic.texts ?? {})) {
    if (typeof text !== "string" || sources[ref]) continue;
    sources[ref] = { ref, origin: "source", label: ref, url: "" };
    passages.push([ref, text]);
  }
  indexProseAmounts(sources, passages, { replayLegacyMagnitudes: !periodic.proseVersion });
  for (const material of snapshots) indexReconciliationRows(material, sources);
  type Value = { value: number; unit: string; period?: string | null; origin: "source" | "computed" };
  const cache = new Map<string, Value>();
  return (ref: string): Value => {
    const known = cache.get(ref);
    if (known) return known;
    if (Object.hasOwn(periodic.computed, ref)) {
      const { value, unit, period } = replayStoredMetric(ref, periodic.computed, sources);
      const found = { value, unit, period, origin: "computed" as const };
      cache.set(ref, found);
      return found;
    }
    const source = sources[ref];
    if (!source?.unit || typeof source.valueBase !== "number" || !Number.isFinite(source.valueBase)) {
      throw new Error("Missing pinned numeric source: " + ref);
    }
    const unit = displayUnit(source);
    return { value: source.valueBase / arithmeticUnit(unit).scale, unit, period: source.period, origin: "source" };
  };
}

function recheckChart(chart: ArtifactChart, periodic: PeriodicState, readNumber: ReturnType<typeof replayNumbers>) {
  const items: RecheckItem[] = [];
  const block = "chart:" + chart.id;
  const compiled = chart.compiled;
  const refs = periodic.chartPointRefs?.[chart.id];
  if (!compiled?.series.length || !refs) {
    items.push({ block, kind: "figure", ref: chart.id, shown: chart.title, status: "unreadable", reason: "Missing chart data or point references" });
    return items;
  }
  for (const series of compiled.series) {
    const ids = refs[series.id] ?? [];
    let next = 0;
    for (const [i, value] of series.values.entries()) {
      if (value === null) continue;
      const ref = ids[next++] ?? "";
      const shown = series.text[i] ?? "";
      try {
        const input = readNumber(ref);
        const unit = series.unit === "per_share" ? (series.currency ?? "USD") + "/shares" : series.unit;
        const expected = arithmeticValueInUnit(input, unit);
        const holds = expected === value && input.period?.endsWith(compiled.periods[i]?.end) &&
          shown === formatFigure(expected, series.unit, series.currency);
        items.push({ block, kind: "figure", ref, shown, status: holds ? "holds" : "differs",
          ...(!holds ? {reason: "Chart point differs from pinned date, value or label"} : {}) });
      } catch (error) {
        items.push({ block, kind: "figure", ref, shown, status: "unreadable", reason: String(error) });
      }
    }
    if (ids.length !== next) items.push({ block, kind: "figure", ref: series.id, shown: series.label, status: "differs", reason: "Chart point count changed" });
  }
  return items;
}

export async function recheckFiling(env: AnalysisEnv, ticker: string, subject: string): Promise<RecheckResult | null> {
  const document = await readPublishedDocument(env, "filing-report", ticker, subject);
  if (!document) return null;
  const work = await readWorkState<FilingWork>(env, "filing-report", ticker, subject);
  const known = new Map(document.sources.map(s => [s.id, s]));
  const texts = new Map<string, { text: string; exact?: number } | null>();
  let refs = [work?.material, ...(work?.periodic?.materials ?? [])].filter((ref): ref is NonNullable<typeof ref> => !!ref);
  if (!refs.length && /^earnings:\d{4}-\d{2}-\d{2}$/.test(subject)) {
    const periodEnd = subject.slice("earnings:".length);
    const mats = await listFilingMaterials(env, ticker).catch(() => []);
    refs = mats.flatMap((m) =>
      m.status === "ready" && (m.filing.reportDate || "").slice(0, 10) === periodEnd ? [m.ref] : []);
  }
  const periodic = work?.periodic;
  const bound = periodic && (periodic.numericVersion === "bound-metric.v1" || Object.values(periodic.computed ?? {}).some(c => c.numericPlan !== undefined));
  const snapshots = await Promise.all([...new Map(refs.map(ref => [`${ref.accession}:${ref.version}`, ref])).values()].map(async ref => {
    const snapshot = await readMaterialSnapshot(env, ref);
    return bound ? withSourceReadings(env, snapshot) : snapshot;
  })).catch(error => {
    if (!bound) throw error;
    return [];
  });
  const readNumber = bound ? replayNumbers(snapshots, periodic) : undefined;
  const facts = new Map(snapshots.flatMap(material => material.facts.map(f => [f.factId, f.value] as const)));
  const typedFacts = new Map(snapshots.flatMap(material => material.facts.map(f => [f.factId, { value: f.value, unit: f.unit, kind: "fact" as const, material: material.ref }] as const)));
  const recompute = (id: string, seen = new Set<string>()): number | undefined => {
    if (facts.has(id)) return facts.get(id);
    if (seen.has(id)) return undefined;
    const computed = work?.periodic?.computed[id];
    if (!computed) return undefined;
    if (computed.provenance?.unitContract === "generic-compute-units.v1") {
      try { return replayComputed(id, work!.periodic!.computed, name => typedFacts.get(name) ?? null).value; }
      catch { return undefined; }
    }
    const inputs: Record<string, number> = {};
    for (const name of namesIn(computed.formula)) { const value = recompute(name, new Set([...seen, id])); if (value === undefined) return undefined; inputs[name] = value; }
    return evaluate(computed.formula, inputs);
  };
  const read = async (id: string): Promise<{ text: string; exact?: number } | null> => {
    if (texts.has(id)) return texts.get(id)!;
    let found: { text: string; exact?: number } | null = null;
    const prov = document.dataProvenance?.[id];
    const computed = work?.periodic?.computed?.[id];
    if (computed) {
      const value = recompute(id);
      found = value === undefined ? null : { text: `${computed.label}: ${value} ${computed.unit}`, exact: value };
    } else if (prov?.origin === "computed") {
      found = { text: `${prov.label}: ${prov.value} ${prov.unit}`, exact: prov.value };
    } else if (prov?.origin === "source" && typeof prov.valueBase === "number") {
      found = { text: `${prov.label}: ${prov.shown ?? prov.valueBase} ${prov.unit ?? ""}`.trim(), exact: prov.valueBase };
    } else {
      let source: Awaited<ReturnType<typeof sourceText>> = null;
      for (const material of snapshots) { source = await sourceText(env, material, id); if (source) break; }
      if (source) found = { text: source.text, ...(source.exact === undefined ? {} : { exact: source.exact }) };
      else if (work?.periodic?.texts?.[id] !== undefined) found = { text: work.periodic.texts[id]! };
      else if (work?.web?.[id] !== undefined) found = { text: work.web[id]! };
    }
    texts.set(id, found);
    return found;
  };
  const items: RecheckItem[] = [];
  for (const block of document.blocks) {
    const check = checkBlock(block.html, {
      sourceUrl: ref => known.has(ref) ? known.get(ref)!.url : bound ? null : undefined,
      charts: new Set(document.charts.map(c => c.id)),
      isComputedRef: ref => Boolean(bound || work?.periodic?.computed?.[ref] || document.dataProvenance?.[ref]?.origin === "computed"),
    });
    for (const claim of check.claims) {
      const ref = claim.kind === "figure" ? claim.ref : claim.source;
      const shown = claim.kind === "figure" ? claim.shown || String(claim.value) : claim.text.slice(0, 160);
      if (readNumber && claim.kind === "figure") {
        try {
          const value = readNumber(ref);
          const expected = formatAmount(value.value, value.unit);
          const holds = claim.origin === value.origin && claim.value === value.value && claim.shown === expected;
          items.push({ block: block.id, kind: claim.kind, ref, shown, status: holds ? "holds" : "differs",
            ...(!holds ? { reason: "Expected " + expected + " from pinned " + value.origin } : {}) });
        } catch (error) {
          items.push({ block: block.id, kind: claim.kind, ref, shown, status: "unreadable", reason: String(error) });
        }
        continue;
      }
      const source = await read(ref).catch(() => null);
      if (!source) { items.push({ block: block.id, kind: claim.kind, ref, shown, status: "unreadable", reason: "the source cannot be read back" }); continue; }
      const holds = claim.kind === "quote" ? quoteInText(claim.text, source.text) : figureInText(claim.value, source.exact !== undefined ? String(source.exact) : source.text);
      items.push({ block: block.id, kind: claim.kind, ref, shown, status: holds ? "holds" : "differs", ...(holds ? {} : { reason: claim.kind === "quote" ? "the words are not in the source" : `the source now reads ${source.exact !== undefined ? source.exact : "no such number"}` }) });
    }
  }
  if (readNumber && periodic) {
    for (const chart of document.charts) items.push(...recheckChart(chart, periodic, readNumber));
  }
  const count = (status: RecheckItem["status"]) => items.filter(i => i.status === status).length;
  const result: RecheckResult = { version: document.version, checked: items.length, holds: count("holds"), differs: count("differs"), unreadable: count("unreadable"), items };
  await recordCheck(env, "filing-report", ticker, subject, document.version, "recheck", 0, { ...result, items: items.filter(i => i.status !== "holds") });
  return result;
}
