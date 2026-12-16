import { z } from "zod";
import { type ReviewDraft, type ReviewEvidence, planAnalysis } from "../../../ai/analysis/index.ts";
import type { MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import type {
  DataProvenanceSourceEntry,
  ResearchMemoryItem,
  ArtifactDocument,
} from "../../../foundation/publishing/artifact-contract.ts";
import { parseHtml, nodeText } from "../../../foundation/publishing/artifact-runtime/html.ts";
import type { FilingSpec, PeriodicState } from "./filing-spec.ts";
import type { VerifiedFilingDeliverables } from "./pi-pipeline.ts";
import type { FilingHistory } from "./history.ts";

export const historyCheckSchema = z
  .object({
    id: z.string().min(1),
    outcome: z.enum(["confirmed", "weakened", "refuted", "unresolved"]),
    finding: z.string().trim().min(4).max(1100),
    refs: z.array(z.string().min(1)).max(10),
  })
  .strict();
export type HistoryCheck = z.infer<typeof historyCheckSchema>;

export function validateHistoryChecks(
  history: FilingHistory | undefined,
  checks: HistoryCheck[],
  currentRefs: ReadonlySet<string>,
  facts: ReadonlySet<string>,
) {
  const ids = new Set(history?.judgments.map((j) => j.id));
  const errors: string[] = [];
  if (ids.size && !checks.length)
    errors.push(
      "Test a relevant past judgment from in/history.json in meta.historyChecks. Use unresolved for missing evidence.",
    );
  for (const check of checks) {
    if (!ids.delete(check.id)) errors.push("Unknown or duplicate historical judgment " + check.id);
    if (check.refs.some((ref) => !facts.has(ref))) errors.push(check.id + " has an unrecognized evidence reference");
    if (check.outcome !== "unresolved" && !check.refs.some((id) => currentRefs.has(id)))
      errors.push(check.id + " needs current primary evidence, not a prior opinion");
  }
  return errors;
}

// Future tests are derived from the accepted analysis, not from the author's notes.
export function nextJudgments(chains: NonNullable<PeriodicState["investmentChains"]>): ResearchMemoryItem[] {
  return chains.slice(0, 8).map((c, i) => ({
    id: "thesis-" + (i + 1),
    statement: c.revisedAssumption.slice(0, 1000),
    test: c.verification.slice(0, 1000),
    falsifier: c.counterEvidence.slice(0, 700),
    duePeriod: c.window.slice(0, 140) || null,
    refs: [...new Set([...c.sourceIds, ...c.computationRefs])].slice(0, 24),
  }));
}

export function filingPlan(spec: FilingSpec, snapshot: MaterialSnapshot, priorCount: number) {
  const complex =
    snapshot.tables.length >= 35 ||
    snapshot.blocks.some(
      (b) =>
        b.kind === "paragraph" &&
        /material weakness|no longer be relied|restatement|going concern|default under|contingent consideration|going private/i.test(
          b.readingText ?? b.text ?? "",
        ),
    );
  return planAnalysis({
    kind: "filing",
    evidenceCount: snapshot.tables.length + Math.ceil(snapshot.facts.length / 12),
    historyCount: priorCount,
    complex,
  });
}

export const filingReviewInstructions = `For financial disclosures check the primary filing and the supplied originals independently. Audit exact wording in the first screen including who stated or withdrew what, estimates vs reported figures, balance versus activity, exposure versus collateral, segment versus consolidated denominators and continuing obligations. Test point-in-time comparisons and active past predictions against current facts. Verify at least one candidate omission or counterexample outside the primary thesis. Demand support for material attributions. Avoid stylistic rewrites. Differences from rounding, clearly named scenarios and honest gaps are not errors. Ask for a concise correction with a precise source ID. Describe the actual evidence rather than inferring it from a filing label. Where search returns older records, never attribute them to the current period.`;

export const researchContract = `
## Independent review and longitudinal research
Keep your own research agenda. Read /workspace/in/history.json and query /workspace/in/trends.jsonl with targeted grep or exec. Compare multiple earlier periods when available, relate a material trend to current evidence and test the best competing explanation. Separate annual, quarterly, year-to-date and point-in-time figures. Never invent a missing quarter. Current facts and citations take precedence over older theses.
- If history.judgments has entries, test at least one material prior judgment in meta.json: historyChecks:[{id:"exact historical id",outcome:"confirmed"|"weakened"|"refuted"|"unresolved",finding:"what the present evidence says",refs:["current fact or passage id"]}]. Use {{ref}} for numbers. If empty, don't fabricate a prior thesis. Use investmentChains with concrete verification, window and counterEvidence to leave falsifiable predictions for future filings.
- Use in-period facts from trends and the full disclosures. Do not present a total without checking its scope. For material regulatory, accounting, commitment or governance claims cite a precise passage using meaningful linked prose. Never transfer a condition, escrow or warranty from one agreement to another. Name the actor and cite their exact action.
- Optional early challenge: import {challenge} from "codemode:spontra"; await challenge({query:"a short question",refs:["source id"]}). Separate context and no publishing authority. Keep only useful evidence.
- Budget time for revision. Once verify() and preview() are clean and you have looked at the mobile screenshot, call await review() from "codemode:spontra" in a separate exec. Address blocking objections or contest with evidence, write out/review-reply.json per feedback and call review() again after fixes. Never change the reviewed output after approval. Finish immediately when approved. There is no need to narrate the review to the reader.
`;

export function filingEvidence(
  materials: MaterialSnapshot[],
  sources: Record<string, DataProvenanceSourceEntry>,
  external: { sourceId: string; text?: string | null }[] = [],
): ReviewEvidence[] {
  const result = new Map<string, ReviewEvidence>();
  for (const material of materials) {
    const prefix = material.filing.form + " " + material.filing.reportDate + " " + material.ref.accession;
    for (const b of material.blocks) {
      const text = b.readingText ?? b.text;
      if (!text || b.kind === "code" || result.has(b.id)) continue;
      result.set(b.id, {
        id: b.id,
        label: prefix + " · " + b.title,
        text,
        period: material.filing.reportDate,
        url: b.sourceUrl,
      });
    }
  }
  for (const src of external)
    if (src.text && !result.has(src.sourceId))
      result.set(src.sourceId, {
        id: src.sourceId,
        label: sources[src.sourceId]?.label ?? src.sourceId,
        text: src.text,
      });
  for (const [id, s] of Object.entries(sources)) {
    if (result.has(id) || typeof s.valueBase !== "number" || !s.unit) continue;
    result.set(id, {
      id,
      label: [s.filingLabel, s.statement].filter(Boolean).join(" / "),
      period: s.period ?? undefined,
      text: [s.label, s.shown, "normalized " + s.valueBase + " (base units, declared " + s.unit + ")", s.locator]
        .filter(Boolean)
        .join(" · "),
      url: s.url,
    });
  }
  return [...result.values()];
}

export function filingReviewDraft(
  assembled: VerifiedFilingDeliverables,
  spec: FilingSpec,
  base?: ArtifactDocument | null,
  materials: MaterialSnapshot[] = [],
): ReviewDraft {
  const { doc, periodic: p, noRevision } = assembled;
  if (noRevision) {
    if (!base) throw Error("Cannot review a no-revision decision without the prior published report.");
    const sections = base.blocks.map((b) => ({
      id: b.id,
      text: nodeText(parseHtml(b.html).nodes).trim(),
      refs: [] as string[],
    }));
    const refs = noRevision.checkedSources.flatMap((id) => {
      const material = materials.find((m) => m.ref.accession === id);
      if (!material) return [id];
      return material.blocks
        .filter((b) => b.kind !== "code")
        .slice(0, 6)
        .map((b) => b.id);
    });
    sections.push({
      id: "no-revision",
      text: "Verify this proposed decision to retain the prior version: " + noRevision.reason,
      refs,
    });
    return {
      fingerprint: JSON.stringify([spec.attempt, spec.material, base, noRevision.checkedSources, noRevision.reason]),
      sections,
    };
  }
  if (!doc) throw Error("Missing report");
  const data = doc.dataProvenance ?? {};
  const sections = doc.blocks.map((b) => {
    const refs = new Set<string>();
    const formulas: string[] = [];
    const visited = new Set<string>();
    const visit = (id: string) => {
      if (visited.has(id)) return;
      visited.add(id);
      const entry = data[id];
      if (entry?.origin !== "computed") {
        refs.add(id);
        return;
      }
      for (const i of entry.inputs) visit(i.ref);
      formulas.push([entry.label, entry.codeSnippet, entry.unit, ...entry.inputs.map((i) => i.ref)].join(" | "));
    };
    for (const id of b.sources) visit(id);
    for (const match of b.html.matchAll(/data-ref="([^"]+)"/g)) visit(match[1]!);
    for (const match of b.html.matchAll(/data-chart="([^"]+)"/g))
      for (const id of p?.chartRefs?.[match[1]!] ?? []) visit(id);
    return {
      id: b.id,
      text: [nodeText(parseHtml(b.html).nodes).trim(), ...formulas.slice(0, 8)].join("\n"),
      refs: [...refs],
    };
  });
  const charts = doc.charts.map((c) => ({ title: c.title, points: c.points }));
  const thesis = {
    title: doc.title,
    card: p?.reportCard,
    charts,
    judgments: p?.historyChecks,
    watch: doc.researchMemory,
    reasoning: p?.investmentChains?.map((c) => ({
      evidence: c.newEvidence,
      effect: c.financialEffect,
      valuation: c.valuationEffect,
      contrary: c.counterEvidence,
    })),
  };
  sections.push({
    id: "research",
    text: JSON.stringify(thesis),
    refs: [
      ...new Set([
        ...(p?.historyChecks ?? []).flatMap((c) => c.refs),
        ...(doc.researchMemory ?? []).flatMap((j) => j.refs),
      ]),
    ].filter((id) => data[id]?.origin !== "computed"),
  });
  return {
    sections,
    fingerprint: JSON.stringify([
      spec.attempt,
      spec.material,
      p?.materials,
      doc,
      p?.investmentChains,
      p?.historyChecks,
      p?.reportCard,
      assembled.copy,
      assembled.metaStatus,
      assembled.missingFactors,
    ]),
  };
}

// A reproducible calculation can still overstate precision. Flag a rounded
// narrative amount only when a unique, more precise table match exists in
// that same filing. Never silently replace a period chosen by the author.
const cashFlow =
  /\b(?:(?:net )?cash (?:flow (?:from|provided by)|provided by|used in) operating activities|operating cash flow)\b/i;
const amountScales: Record<string, number> = { trillion: 1e12, billion: 1e9, million: 1e6, thousand: 1e3 };
function accession(url: string) {
  return /\/edgar\/data\/\d+\/(\d{18})\//i.exec(url)?.[1];
}
export function precisionIssues(sources: Record<string, DataProvenanceSourceEntry>, used: Iterable<string>) {
  const issues: string[] = [];
  const tables = Object.values(sources).filter(
    (s) =>
      s.ref.startsWith("f") &&
      s.unit &&
      typeof s.valueBase === "number" &&
      s.period &&
      /\d{4}-\d{2}-\d{2}$/.test(s.period) &&
      !("dimensions" in s && s.dimensions),
  );
  for (const ref of new Set(used)) {
    const src = sources[ref];
    if (!ref.startsWith("n_") || !src || !src.valueBase || !src.shown || !src.unit) continue;
    const filing = accession(src.url);
    const printed = /[\d,]+(?:\.(\d+))?\s*(trillion|billion|million|thousand)$/i.exec(src.shown);
    if (
      !filing ||
      !printed ||
      /\b(?:guidance|outlook|projected|forecast|expects?|estimated|non-GAAP|adjusted)\b/i.test(src.label)
    )
      continue;
    const step = amountScales[printed[2]!.toLowerCase()]! / 10 ** (printed[1]?.length ?? 0);
    const matches = new Map<string, DataProvenanceSourceEntry>();
    for (const cell of tables) {
      if (
        cell.unit !== src.unit ||
        accession(cell.url) !== filing ||
        cell.valueBase === src.valueBase ||
        Math.round(Math.abs(cell.valueBase!) / step) * step !== Math.abs(src.valueBase) ||
        Math.sign(cell.valueBase!) !== Math.sign(src.valueBase)
      )
        continue;
      const label = cell.label.toLowerCase().trim();
      if (
        !(cashFlow.test(src.label) && cashFlow.test(label)) &&
        !(label.length >= 9 && src.label.toLowerCase().includes(label))
      )
        continue;
      matches.set(JSON.stringify([cell.period, cell.valueBase, label]), cell);
    }
    if (matches.size !== 1) continue;
    const cell = [...matches.values()][0]!;
    issues.push(
      ref +
        " uses rounded prose. Check the table value " +
        cell.ref +
        " (" +
        cell.label +
        ", " +
        cell.period +
        "). Use the matching table period for calculations or omit the derived precision.",
    );
  }
  return issues;
}

// Only compare a specific licensing claim to a scoped exception in the current
// filing when the same list of named destinations identifies the rule.
const licensing = /\blicen[cs](?:es?|ing|ed)\b/i;
const exclusions = /\b(?:unless|except(?:ion|ions)?|exclusions?|exempt(?:ed|ions?)?)\b/i;
const words = (s: string) => new Set(s.match(/\b[A-Z][a-z]{3,}\b/g) ?? []);
export function licensingConditions(primary: MaterialSnapshot) {
  return primary.blocks.flatMap((b) => {
    if (b.kind !== "paragraph") return [];
    const sentences = (b.readingText ?? b.text ?? "").split(/(?<=[.!?])\s+/);
    return sentences
      .filter(
        (s) => licensing.test(s) && exclusions.test(s) && /\b(?:exports?|reexports?|transfers?|shipments?)\b/i.test(s),
      )
      .map((s) => ({ ref: b.id, names: words(s), coveredProducts: /\bcovered (?:\w+ ){0,3}products\b/i.test(s) }))
      .filter((s) => s.names.size >= 3);
  });
}
export function licensingIssues(text: string, conditions: ReturnType<typeof licensingConditions>) {
  for (const sentence of text.split(/(?<=[.!?])\s+|\n/)) {
    if (!licensing.test(sentence)) continue;
    const terms = words(sentence);
    for (const c of conditions) {
      if ([...terms].filter((t) => c.names.has(t)).length < 3) continue;
      if (
        !exclusions.test(sentence) ||
        (c.coveredProducts &&
          !/\b(?:certain|specified|applicable|covered|regulated|affected|restricted|qualifying)\s+(?:\w+ ){0,3}(?:products?|items?|chips?|equipment|goods|hardware|devices?)\b/i.test(
            sentence,
          ))
      )
        return [
          "Check " +
            c.ref +
            ". Preserve the scope of covered exports and the explicit licensing exception in the same sentence, or omit the country-specific claim.",
        ];
    }
  }
  return [];
}
