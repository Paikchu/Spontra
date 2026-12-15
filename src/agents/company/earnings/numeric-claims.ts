import type { DataProvenanceSourceEntry } from "../../../foundation/publishing/artifact-contract.ts";
import type { MaterialSnapshot } from "../../../foundation/filing-material/contract.ts";
import type { WorkspaceComputationRecord } from "../../../ai/computer/contract.ts";
import { arithmeticUnit } from "../../../lib/computed-units.ts";

type Source = DataProvenanceSourceEntry & { revenueScope?: string };
type Computation = WorkspaceComputationRecord & { period?: string };

// A segment may describe the customer while the printed denominator is company revenue.
// Derive it from the disclosure itself. Never infer it from a segment axis alone.
export function indexRevenueScopes(material: MaterialSnapshot, sources: Record<string, Source>) {
  const contexts = new Map<string, string>();
  const lines: string[] = [];
  for (const b of material.blocks) {
    if (b.kind !== "paragraph") continue;
    const text = b.readingText ?? b.text ?? "";
    if (!/customers?/i.test(text)) continue;
    const denominators = new Set(
      Array.from(text.matchAll(/%\s+of\s+(?:our\s+)?([\p{L} .&-]{1,42}?)\s+revenues?\b/giu), (match) =>
        match[1]!.trim().replace(/\s+/g, " "),
      ),
    );
    if (denominators.size !== 1) continue;
    const scope = [...denominators][0]!;
    if (!/^(?:total|consolidated|[A-Z])/u.test(scope)) continue;
    contexts.set(b.id, scope);
    for (const source of Object.values(sources)) {
      if (source.ref.startsWith("n_" + b.id + "_") && source.unit === "percent") source.revenueScope = scope;
    }
  }
  for (const fact of material.facts) {
    const scope = contexts.get(fact.passageId);
    const src = sources[fact.factId];
    if (!src || !scope || !/concentrationrisk/i.test(fact.concept ?? "")) continue;
    src.revenueScope = scope;
    lines.push(JSON.stringify({ ref: fact.factId, denominator: scope + " revenue", source: fact.passageId }));
  }
  return lines;
}

const normalized = (s: string) =>
  s
    .toLowerCase()
    .replaceAll(".", "")
    .replace(/\bu\s*s\b/g, "united states")
    .replace(/\b(?:total|company|consolidated|global|worldwide)\b/g, "total")
    .replace(/\s+/g, " ")
    .trim();
const numericTokens = /\{\{([a-zA-Z0-9_.:-]+)\}\}/g;

export function numericClaimIssues(
  text: string,
  sources: Record<string, Source>,
  computed: Record<string, Computation>,
): string[] {
  const issues = new Set<string>();
  for (const sentence of text.split(/\n+|(?<=[.!?])\s+(?=[A-Z])/)) {
    const references = [...sentence.matchAll(numericTokens)];
    for (const m of references) {
      const ref = m[1]!;
      const scope = sources[ref]?.revenueScope;
      if (!scope) continue;
      const suffix = sentence.slice(m.index! + m[0].length, m.index! + m[0].length + 130);
      const denominator = /^\s*(?:of|from)\s+(.{0,65}?)revenues?\b/i.exec(suffix);
      if (denominator && !normalized(denominator[1]!).includes(normalized(scope))) {
        issues.add(ref + " uses " + scope + " revenue as denominator. Name that scope explicitly.");
      }
    }
    const shift = /\bfrom (?:a )?net (debt|cash)\b.{0,85}?\bto (?:a )?net (cash|debt)\b/i.exec(sentence);
    if (shift && shift[1]!.toLowerCase() !== shift[2]!.toLowerCase()) {
      const positions = references
        .flatMap((m) => {
          const rec = computed[m[1]!];
          if (!rec || !/\bnet (cash|debt)\b/i.test(rec.label)) return [];
          const ends = new Set(rec.inputs.map((i) => i.period?.match(/\d{4}-\d{2}-\d{2}$/)?.[0]));
          if (ends.size !== 1 || ends.has(undefined)) return [];
          return [{ end: [...ends][0]!, net: /\bnet debt\b/i.test(rec.label) ? -rec.value : rec.value }];
        })
        .sort((a, b) => a.end.localeCompare(b.end));
      const direction = shift[1]!.toLowerCase() === "debt" ? 1 : -1;
      if (
        positions.length !== 2 ||
        positions[0]!.end === positions[1]!.end ||
        positions[0]!.net * direction >= 0 ||
        positions[1]!.net * direction <= 0
      ) {
        issues.add(
          "A reversal from net debt to cash or vice versa needs two dated, opposite-signed net positions in the same sentence.",
        );
      }
    }
  }
  return [...issues];
}

/** Compare with the issuer's own cash reconciliation when available. Alternative
 * definitions can still be analyzed if explicitly identified. */
export function reportedCashFlowIssues(sources: Record<string, Source>, computed: Record<string, Computation>) {
  const issues: string[] = [];
  const reported = Object.values(sources).filter(
    (s) => /^free cash flow$/i.test(s.label.trim()) && s.unit && typeof s.valueBase === "number",
  );
  for (const rec of Object.values(computed)) {
    if (
      !/\b(?:free cash flow|FCF)\b/i.test(rec.label) ||
      /\b(?:adjusted|alternative|scenario|proxy|sensitivity|estimated|excl\w*|delta|change|growth|difference)\b/i.test(
        rec.label,
      )
    )
      continue;
    const unit = arithmeticUnit(rec.unit);
    if (!/^[A-Z]{3}$/.test(unit.baseUnit)) continue;
    const peers = reported.filter((s) => s.period === rec.period && arithmeticUnit(s.unit!).baseUnit === unit.baseUnit);
    if (peers.length && !peers.some((s) => Math.abs(s.valueBase! - rec.value * unit.scale) < 0.01)) {
      issues.push(
        rec.id +
          " differs from the issuer's free cash flow (" +
          peers[0]!.ref +
          "). Check the full reconciliation, including principal payments. Explicitly label any alternative definition in the metric and prose.",
      );
    }
  }
  return issues;
}

// An issuer's warning not to rely on an auditor's prior report does not
// establish that the auditor itself withdrew its opinion.
const auditor = /\b(?:audit(?:or|ing)?(?:'s|’s)?|independent (?:registered )?(?:public )?accounting firm)\b/i;
const withdrawn = /\b(?:withdrawn|withdrawal|withdrew|withdraws?)\b/i;
const opinion = /\b(?:opinion|audit report|report on internal control)\b/i;

export function auditEvidence(passages: Iterable<[string, string]>) {
  const supported = new Set<string>();
  for (const [ref,text] of passages) {
    for (const sentence of text.split(/(?<=[.!?])\s+/)) {
      if (auditor.test(sentence) && opinion.test(sentence) && withdrawn.test(sentence)
          && !/\b(?:not|never|could|may|might|should|if|whether)\b/i.test(sentence)) supported.add(ref);
    }
  }
  return supported;
}

export function requireAuditSource(text: string, supported: ReadonlySet<string>, cited: readonly string[]) {
  const claims = text.split(/(?<=[.!?])\s+|\n/).some(sentence =>
    auditor.test(sentence) && opinion.test(sentence) && withdrawn.test(sentence) &&
    !/\b(?:no|not|never|could|may|might|whether)\s+(?:have\s+|be\s+|an?\s+)?withdraw/i.test(sentence));
  if (claims && !cited.some(ref=>supported.has(ref))) {
    throw Error("Auditor withdrawal requires an explicit cited original passage. Distinguish an issuer's non-reliance disclosure and preserve the speaker, scope and period.");
  }
}
