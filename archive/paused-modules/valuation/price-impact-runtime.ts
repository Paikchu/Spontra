import type { PriceImpact, PriceImpactScenario } from "./price-impact-contract.ts";
import type { ReferenceQuote, ValuationPublication } from "./contract.ts";

const usableQuote = (q: ReferenceQuote | null, code: string): q is ReferenceQuote => !!q && q.usable && Number.isFinite(q.price) && q.price > 0 && q.currency === code && /^\d{4}-\d{2}-\d{2}$/.test(q.priceDate) && Number.isFinite(Date.parse(q.priceDate));
/** Reuses published model values, evidence and dates. No model call, fresh calculation or event attribution on a page read. */
export function priceImpactOf(report: ValuationPublication, options: { latestQuote?: ReferenceQuote | null; outdated?: boolean; dependencyStatus?: "valid" | "review_required" | "unavailable" } = {}): PriceImpact {
  const model = report.model;
  const reference = usableQuote(report.quote, report.currency) && report.quote.priceDate <= report.researchAsOf.slice(0, 10) ? report.quote : null;
  const latest = usableQuote(options.latestQuote ?? null, report.currency) && options.latestQuote!.priceDate >= (reference?.priceDate ?? "") ? options.latestQuote! : null;
  const missing = report.gaps.map(g => g.field ? `${g.field}: ${g.message}` : g.message);
  if (options.dependencyStatus && options.dependencyStatus !== "valid") missing.push("adopted public research needs review; dependent quantitative results are suspended");
  if (!reference) missing.push("usable same-currency frozen report quote");
  if (!model) missing.push("validated valuation model");
  if (!model?.shares.economic || model.shares.economic <= 0) missing.push("positive economic share count");
  const bridge = model?.valuationBridge ?? null;
  const eventChange = bridge && Number.isFinite(bridge.totalDelta) && Number.isFinite(bridge.priorBase)
    ? {
      absolute: bridge.totalDelta,
      fraction: bridge.priorBase > 0 ? bridge.totalDelta / bridge.priorBase : null,
      beforeResultId: `price-impact:${bridge.priorVersionId}`,
      afterResultId: `price-impact:${report.versionId}`,
      evidenceIds: report.evidence.slice(0, 6).map(e => e.evidenceId),
    }
    : null;
  const identity = {
    schemaVersion: "price-impact.v1" as const, resultId: `price-impact:${report.versionId}`, ticker: report.ticker, reportVersionId: report.versionId,
    financialPeriodEnd: report.financialPeriodEnd, valuationAsOf: report.researchAsOf, generatedAt: report.generatedAt, inputFingerprint: report.baseInputFingerprint,
    calculatorVersion: report.calculatorVersion, currency: report.currency, modelType: model?.modelType ?? null,
    referenceQuote: reference, latestQuote: latest,
    marketChange: reference && latest ? { absolute: latest.price - reference.price, fraction: latest.price / reference.price - 1, fromDate: reference.priceDate, toDate: latest.priceDate } : null,
    eventChange,
    eventMissingInputs: eventChange ? [] : ["matched before/after event models with controlled assumptions and attribution evidence"],
    freshnessStatus: options.dependencyStatus && options.dependencyStatus !== "valid" ? "review_required" as const : options.outdated ? "updating" as const : report.reportStatus === "ready" ? "valid" as const : "unavailable" as const,
    missingInputs: missing, counterEvidence: report.sections.counterEvidence, nextChecks: report.sections.nextChecks, evidenceIds: report.evidence.map(e => e.evidenceId),
  };
  const probabilities = model?.scenarioProbabilities ? Object.values(model.scenarioProbabilities).map(p => p.probability) : model ? Object.values(model.scenarios).map(s => s.probability) : [];
  const specifiedProbabilities = probabilities.filter((p): p is number => p != null);
  const invalidProbabilities = specifiedProbabilities.length > 0 && (specifiedProbabilities.length !== probabilities.length || specifiedProbabilities.some(p => !Number.isFinite(p) || p < 0) || Math.abs(specifiedProbabilities.reduce((sum, p) => sum + p, 0) - 1) > 1e-6);
  if (invalidProbabilities) missing.push("valid scenario probabilities summing to one; failed cases cannot be renormalized");
  const invalid = !!options.dependencyStatus && options.dependencyStatus !== "valid" || invalidProbabilities || !Number.isFinite(Date.parse(report.researchAsOf)) || !Number.isFinite(Date.parse(report.generatedAt)) || report.reportStatus !== "ready" || !model || model.currency !== report.currency || !Number.isFinite(model.shares.economic) || model.shares.economic <= 0 || model.verification?.ok === false || model.gates?.some(g => g.status === "fail") || report.gaps.some(g => ["identity_mismatch", "conflicting_sources", "calculation_rejected", "review_incomplete", "unresolved_counter_evidence"].includes(g.code));
  if (invalid || options.outdated) return { ...identity, quantificationStatus: "unavailable", scenarios: [], sensitivities: [], shares: model?.shares.economic ?? null, horizonMonths: model?.forward?.months ?? null };
  const known = new Set([...report.evidence.map(e => e.evidenceId), ...report.facts.map(f => f.id), ...report.diagnostics.map(d => d.key)]);
  const scenarios: PriceImpactScenario[] = [];
  for (const key of ["bear", "base", "bull"] as const) {
    const s = model.scenarios[key];
    const perShare = s.valuation?.perShare ?? s.result.perShare;
    if (!Number.isFinite(perShare) || !s.evidenceIds.length || s.evidenceIds.some(id => !known.has(id))) return { ...identity, freshnessStatus: "review_required", missingInputs: [...missing, `validated ${key} scenario and registered evidence`], quantificationStatus: "unavailable", scenarios: [], sensitivities: [], shares: model.shares.economic, horizonMonths: model.forward?.months ?? null };
    scenarios.push({ key, perShare, gapToReference: reference ? perShare / reference.price - 1 : null, narrative: s.narrative, triggers: s.triggers, invalidation: s.invalidation, evidenceIds: s.evidenceIds });
  }
  return { ...identity, quantificationStatus: "quantified", scenarios, sensitivities: model.sensitivities, shares: model.shares.economic, horizonMonths: model.forward?.months ?? null };
}
